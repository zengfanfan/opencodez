import type { Plugin } from "@opencode/plugin/effect"
import { Hash } from "@opencode/util/hash"
import { Clock, Duration, Effect, Schedule, Schema, Scope, Semaphore } from "effect"
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http"
import { ConsoleAccess } from "../../console-access.js"
import { Credential } from "../../credential.js"
import { IntegrationConnection } from "../../integration/connection.js"
import { Model } from "../../model.js"
import { SharedCache } from "../../shared-cache.js"
import { ProviderRefresh } from "./refresh.js"

const interval = Duration.minutes(1)
const none = new Set<string>()
const Body = Schema.Struct({ data: Schema.Array(Schema.Struct({ id: Schema.NonEmptyString })) })
const Snapshot = Schema.Struct({ ids: Schema.Array(Schema.NonEmptyString), confirmedAt: Schema.Number })
type Snapshot = typeof Snapshot.Type
type Result = { kind: "success"; snapshot: Snapshot } | { kind: "denied" | "failed" }
type Account = { key: string; value: Credential.Key | Credential.OAuth }

// The credential digest is private to storage. SharedCache diagnostics only ever see a random request key.
function request(http: HttpClient.HttpClient, account: Account, active: () => boolean): Effect.Effect<Result> {
  const value = account.value
  return Effect.gen(function* () {
    if (!active()) return yield* Effect.fail("account-changed")
    return yield* HttpClient.withScope(http).execute(
      HttpClientRequest.get(new URL("/zen/go/v1/models", ConsoleAccess.server(value))).pipe(
        HttpClientRequest.acceptJson,
        HttpClientRequest.setHeaders(ConsoleAccess.headers(value)),
      ),
    )
  }).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(Body)),
    Effect.scoped,
    Effect.timeout("5 seconds"),
    Effect.retry({ schedule: Schedule.exponential("1 second"), times: 2, while: SharedCache.transient }),
    Effect.flatMap((body) =>
      Clock.currentTimeMillis.pipe(
        Effect.map(
          (confirmedAt): Result => ({
            kind: "success",
            snapshot: { confirmedAt, ids: [...new Set(body.data.map((item) => item.id))].sort() },
          }),
        ),
      ),
    ),
    Effect.catch((error) => {
      const status =
        HttpClientError.isHttpClientError(error) && error.reason._tag === "StatusCodeError"
          ? error.reason.response.status
          : undefined
      return Effect.succeed<Result>({ kind: status === 401 || status === 403 ? "denied" : "failed" })
    }),
    Effect.catchDefect(() => Effect.succeed<Result>({ kind: "failed" })),
  )
}

type Entry = {
  revision: number
  lock: Semaphore.Semaphore
  requestKey: string
  listeners: Set<Effect.Effect<void>>
  status: Model.GoStatus["status"]
  snapshot?: Snapshot
  allowed: ReadonlySet<string>
  completed: number
  applied: number
  retired?: boolean
  initialized?: boolean
  storageError?: boolean
}

// One authority per database and identity. Preserve the write lock across A -> B -> A,
// but never join A's obsolete request or resurrect a denied snapshot.
const databases = new WeakMap<SharedCache.Interface, Map<string, Entry>>()
function acquire(cache: SharedCache.Interface, key: string, revision: number) {
  const entries = databases.get(cache) ?? new Map<string, Entry>()
  databases.set(cache, entries)
  const old = entries.get(key)
  if (old?.revision === revision && !old.retired) return old
  const entry: Entry = {
    revision,
    requestKey: crypto.randomUUID(),
    completed: 0,
    applied: 0,
    lock: old?.lock ?? Semaphore.makeUnsafe(1),
    listeners: new Set(),
    status: old?.status === "unauthorized" ? "unauthorized" : old?.snapshot ? "stale" : "checking",
    snapshot: old?.snapshot,
    allowed: old?.allowed ?? none,
    storageError: old?.storageError,
    initialized: old?.initialized,
  }
  entries.set(key, entry)
  return entry
}

export const startGo = Effect.fn("Go.start")(function* (
  ctx: Plugin.Context,
  http: HttpClient.HttpClient,
  cache: SharedCache.Interface,
) {
  const models = yield* Model.Service
  const credentials = yield* Credential.Service
  const scope = yield* Scope.Scope
  const revision = () => Credential.goRevision(credentials)
  const identify = Effect.gen(function* () {
    const active = yield* ctx.integration.connection.active("opencode-go")
    if (!active) return undefined
    const value = yield* ctx.integration.connection.resolve(active).pipe(Effect.orElseSucceed(() => undefined))
    if (!value || value.type === "external") return null
    const secret = value.type === "key" ? value.key : value.access
    if (!secret.trim()) return null
    const key =
      "go-models:v1:" +
      Hash.sha256(
        JSON.stringify([
          IntegrationConnection.key(active),
          ConsoleAccess.server(value),
          value.metadata?.orgID,
          value.type,
          secret,
        ]),
      )
    return { key, value }
  })
  type View = { revision: number; key?: string | null; generation: string; entry?: Entry }
  let current: View = { generation: crypto.randomUUID(), revision: -1 }
  const reload = ctx.model.reload()
  const valid = (view: View) => view === current && view.revision === revision()
  const allowed = () => (!valid(current) ? none : (current.entry?.allowed ?? (current.key === null ? none : undefined)))
  const status = (): Model.GoStatus => {
    const entry = current.entry
    return {
      generation: current.generation,
      status: !valid(current) ? "checking" : (entry?.status ?? (current.key === null ? "unavailable" : "disconnected")),
      ...(valid(current) && entry?.snapshot ? { confirmedAt: entry.snapshot.confirmedAt } : {}),
      ...(valid(current) && entry?.storageError ? { storageError: true } : {}),
    }
  }
  const matches = (view: View) =>
    Effect.gen(function* () {
      if (!valid(view)) return false
      const account = yield* identify
      return valid(view) && account?.key === view.key
    })

  const run = (view: View, entry: Entry, account: Account, force: boolean) =>
    Effect.gen(function* () {
      const key = account.key
      yield* entry.lock.withPermit(
        Effect.gen(function* () {
          if (entry.initialized || !(yield* matches(view))) return
          const stored = yield* ctx.storage.get(key).pipe(
            Effect.catchDefect(() => {
              entry.storageError = true
              return Effect.succeed(undefined)
            }),
          )
          if (!(yield* matches(view))) return
          entry.initialized = true
          if (stored === "denied") entry.status = "unauthorized"
          if (stored === undefined || stored === "denied") return
          const snapshot = Schema.decodeUnknownOption(Snapshot)(stored)
          const now = yield* Clock.currentTimeMillis
          if (
            snapshot._tag === "None" ||
            !Number.isSafeInteger(snapshot.value.confirmedAt) ||
            snapshot.value.confirmedAt < 0 ||
            snapshot.value.confirmedAt > now
          ) {
            entry.storageError = true
            return
          }
          entry.snapshot = snapshot.value
          entry.allowed = new Set(snapshot.value.ids)
          entry.status = "stale"
        }),
      )
      if (!(yield* matches(view))) return
      if (!entry.applied && entry.status !== "checking") yield* reload
      const { result, sequence } = yield* cache.get({
        key: "opencode-go:" + entry.requestKey,
        // A new location can receive the previous cached result during a forced retry.
        // Number completions inside the shared load, never in the individual consumers.
        load: request(http, account, () => !entry.retired && entry.revision === revision()).pipe(
          Effect.map((result) => ({ result, sequence: ++entry.completed })),
        ),
        force,
        interval,
      })
      const changed = yield* entry.lock.withPermit(
        Effect.gen(function* () {
          if (sequence <= entry.applied || !(yield* matches(view))) return false
          entry.applied = sequence
          if (result.kind === "failed") {
            if (entry.status !== "unauthorized") entry.status = entry.snapshot ? "stale" : "unavailable"
            return true
          }
          entry.snapshot = result.kind === "success" ? result.snapshot : undefined
          entry.status = entry.snapshot ? "confirmed" : "unauthorized"
          entry.allowed = entry.snapshot ? new Set(entry.snapshot.ids) : none
          // Strict KV writes surface disk failures without exposing the private key to KV diagnostics.
          const store: (key: string, value: Schema.Json, strict: boolean) => Effect.Effect<void> = ctx.storage.set
          entry.storageError = yield* store(key, entry.snapshot ?? "denied", true).pipe(
            Effect.as(false),
            Effect.catchDefect(() => Effect.succeed(true)),
          )
          return yield* matches(view)
        }).pipe(Effect.uninterruptible),
      )
      if (changed) yield* Effect.forEach([...entry.listeners], (notify) => notify, { discard: true })
    })

  const sync = Semaphore.makeUnsafe(1)
  const refresh = (mode: "read" | "poll" | "retry", generation?: string) =>
    sync.withPermit(
      Effect.gen(function* () {
        const before = revision()
        const account = yield* identify
        if (before !== revision()) return status()
        const key = account && account.key
        const changed = !valid(current) || key !== current.key
        if (changed) {
          // Environment keys can rotate without a credential event. Do not join the old
          // request if the last active view left this identity and then came back.
          const previous = current.entry
          previous?.listeners.delete(reload)
          if (previous && !previous.listeners.size) previous.retired = true
          const entry = account ? acquire(cache, account.key, before) : undefined
          current = { revision: before, generation: crypto.randomUUID(), key, entry }
          entry?.listeners.add(reload)
          yield* reload.pipe(Effect.forkIn(scope))
        }
        const retry = mode === "retry" && current.generation === generation
        if (account && current.entry && (changed || retry || mode === "poll")) {
          yield* run(current, current.entry, account, retry).pipe(Effect.forkIn(scope))
        }
        return status()
      }),
    )
  yield* models.bindGo({ allowed, status: () => refresh("read"), retry: (generation) => refresh("retry", generation) })
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      current.entry?.listeners.delete(reload)
    }),
  )
  yield* ProviderRefresh.onSwitch("opencode-go", refresh("read"))
  yield* refresh("read")
  yield* Effect.sleep(interval).pipe(Effect.andThen(refresh("poll")), Effect.forever, Effect.forkScoped)
})
