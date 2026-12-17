import { expect } from "bun:test"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http"
import { Database } from "@opencode/core/database/database"
import { KVTable } from "@opencode/core/kv/sql"
import { Credential } from "@opencode/core/credential"
import { Integration } from "@opencode/core/integration"
import { Model } from "@opencode/core/model"
import { Plugin } from "@opencode/core/plugin"
import { PluginHost } from "@opencode/core/plugin/host"
import { startGo } from "@opencode/core/plugin/provider/opencode-go"
import { SharedCache } from "@opencode/core/shared-cache"
import { drain } from "../lib/clock"
import { eventually } from "../lib/eventually"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "./fixture"

const it = testEffect(PluginTestLayer)
const integrationID = Integration.ID.make("opencode-go")
const key = (key: string, metadata?: Record<string, string>) => Credential.Key.make({ type: "key", key, metadata })
const success = (...ids: string[]) => Response.json({ data: ids.map((id) => ({ id })) })
const failure = (status: number) => new Response(null, { status })

const fixture = Effect.gen(function* () {
  const ctx = yield* PluginHost.make(yield* Plugin.Service, "test.go")
  const credentials = yield* Credential.Service
  const integration = yield* Integration.Service
  yield* integration.transform((editor) => editor.method.update({ integrationID, method: { type: "key" } }))
  const { id } = yield* credentials.create({ integrationID, value: key("alpha") })
  const cache = yield* SharedCache.Service
  const models = yield* Model.Service
  const requests: Request[] = []
  const server = { answer: (_request: Request): Response | Promise<Response> | "refused" => success("first") }
  const http = HttpClient.make((request) =>
    Effect.gen(function* () {
      const web = yield* HttpClientRequest.toWeb(request).pipe(Effect.orDie)
      requests.push(web)
      const response = yield* Effect.promise(async () => server.answer(web))
      if (response === "refused")
        return yield* Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, cause: new Error("ECONNREFUSED") }),
          }),
        )
      return HttpClientResponse.fromWeb(request, response)
    }),
  )
  // Independent location bindings share only the global cache, credentials and plugin storage.
  const open = Effect.fn(function* (fresh = false) {
    let binding!: Model.GoView
    let reloads = 0
    const host = {
      ...ctx,
      model: {
        ...ctx.model,
        reload: () =>
          Effect.sync(() => {
            reloads++
          }),
      },
    }
    yield* startGo(host, http, fresh ? { get: cache.get } : cache).pipe(
      Effect.provideService(Model.Service, {
        ...models,
        bindGo: (view) =>
          Effect.sync(() => {
            binding = view
          }),
      }),
    )
    yield* drain
    return { ...binding, reloads: () => reloads }
  })
  return { ctx, credentials, id, requests, server, open }
})

it.effect("coalesces locations, handles empty success, rejects stale retries and broadcasts manual recovery", () =>
  Effect.gen(function* () {
    const { open, requests, server } = yield* fixture
    server.answer = () => failure(429)
    const [a, b] = yield* Effect.all([open(), open()], { concurrency: 2 })
    yield* drain
    expect(requests).toHaveLength(3)
    expect((yield* a.status()).status).toBe("unavailable")
    expect(b.allowed()?.size).toBe(0)
    const before = b.reloads()
    const { generation } = yield* a.status()
    yield* b.retry(generation)
    yield* drain
    expect(requests).toHaveLength(3)
    const response = Promise.withResolvers<Response>()
    server.answer = () => response.promise
    yield* Effect.all([a.retry(generation), a.retry(generation)], { concurrency: 2 })
    yield* drain
    expect(requests).toHaveLength(4)
    response.resolve(success())
    yield* drain
    expect((yield* a.status()).status).toBe("confirmed")
    expect((yield* b.status()).status).toBe("confirmed")
    expect(b.allowed()?.size).toBe(0)
    expect(b.reloads()).toBeGreaterThan(before)
  }),
)

it.effect("restores only valid persisted data, keeps original time and durably revokes a 403", () =>
  Effect.gen(function* () {
    const { open, server, ctx } = yield* fixture
    let time: number | undefined
    yield* Effect.scoped(
      Effect.gen(function* () {
        const a = yield* open()
        time = (yield* a.status()).confirmedAt
        expect(time).toBeDefined()
        expect(a.allowed()?.has("first")).toBe(true)
      }),
    )
    const records = yield* ctx.storage.scan({ prefix: "go-models:" })
    expect(records.entries).toHaveLength(1)
    expect(JSON.stringify(records)).not.toContain("alpha")
    // Bypass KV's in-process read cache to verify both commits actually reached SQLite.
    const db = (yield* Database.Service).db
    const persisted = Effect.gen(function* () {
      const rows = yield* db.select().from(KVTable).all()
      return rows.find((row) => row.key.endsWith(records.entries[0]!.key))?.value
    })
    expect(yield* persisted).toEqual({ ids: ["first"], confirmedAt: time! })
    server.answer = () => "refused"
    yield* Effect.scoped(
      Effect.gen(function* () {
        const b = yield* open(true)
        yield* drain
        const state = yield* b.status()
        expect(state.status).toBe("stale")
        expect(state.confirmedAt).toBe(time)
        expect(b.allowed()?.has("first")).toBe(true)
        server.answer = () => failure(403)
        yield* b.retry(state.generation)
        yield* drain
        expect((yield* b.status()).status).toBe("unauthorized")
        expect(b.allowed()?.size).toBe(0)
      }),
    )
    expect(yield* persisted).toBe("denied")
    server.answer = () => failure(503)
    const c = yield* open(true)
    yield* drain
    expect((yield* c.status()).status).toBe("unauthorized")
    expect(c.allowed()?.size).toBe(0)
    yield* ctx.storage.set(records.entries[0]!.key, { ids: ["wrong"], confirmedAt: "broken" })
    const d = yield* open(true)
    yield* drain
    expect((yield* d.status()).storageError).toBe(true)
    expect(d.allowed()?.size).toBe(0)
  }),
)

it.effect("drops late A after A/B/A, detects same-ID edits and isolates organizations and servers", () =>
  Effect.gen(function* () {
    const { open, server, credentials, id, requests } = yield* fixture
    const pending = Promise.withResolvers<Response>()
    server.answer = () => pending.promise
    const view = yield* open()
    const old = yield* view.status()
    expect(old.status).toBe("checking")
    server.answer = () => success("second")
    yield* credentials.update(id, { value: key("beta") })
    yield* drain
    expect(view.allowed()?.has("second")).toBe(true)
    server.answer = () => success("new")
    yield* credentials.update(id, { value: key("alpha") })
    expect(view.allowed()?.has("second")).toBe(false)
    yield* drain
    pending.resolve(success("old"))
    yield* drain
    expect([...view.allowed()!]).toEqual(["new"])
    yield* view.retry(old.generation)
    yield* credentials.update(id, { label: "renamed" })
    yield* drain
    expect(requests).toHaveLength(3)
    server.answer = () => failure(400)
    const scopes: Record<string, string>[] = [
      { orgID: "org" },
      { orgID: "org", server: "https://console.example/path" },
    ]
    for (const metadata of scopes) {
      yield* credentials.update(id, { value: key("alpha", metadata) })
      yield* drain
      expect(view.allowed()?.size).toBe(0)
      expect(requests.at(-1)?.headers.get("x-org-id")).toBe("org")
    }
    expect(requests.at(-1)?.url).toBe("https://console.example/zen/go/v1/models")
    expect(requests).toHaveLength(5)
  }),
)

it.effect("bounds timeouts, retries in the next minute and stays revoked on storage failure", () =>
  Effect.gen(function* () {
    const { open, server, requests, ctx } = yield* fixture
    server.answer = () => new Promise(() => {})
    const view = yield* open()
    expect((yield* view.status()).status).toBe("checking")
    yield* TestClock.adjust("20 seconds")
    yield* drain
    expect(requests).toHaveLength(3)
    expect((yield* view.status()).status).toBe("unavailable")
    server.answer = () => success("working")
    yield* TestClock.adjust("40 seconds")
    yield* drain
    expect(view.allowed()?.has("working")).toBe(true)
    const original = ctx.storage.set
    Object.assign(ctx.storage, { set: () => Effect.die(new Error("read-only")) })
    server.answer = () => failure(401)
    yield* view.retry((yield* view.status()).generation)
    yield* drain
    Object.assign(ctx.storage, { set: original })
    server.answer = () => failure(400)
    yield* view.retry((yield* view.status()).generation)
    yield* drain
    const state = yield* view.status()
    expect(state.storageError).toBe(true)
    expect(state.status).toBe("unauthorized")
    expect(view.allowed()?.size).toBe(0)
  }),
)

it.effect("distinguishes pending activation from a disabled Go plugin without awaiting plugin startup", () =>
  Effect.gen(function* () {
    const models = yield* Model.Service
    const plugins = yield* Plugin.Service
    expect((yield* models.goStatus()).status).toBe("checking")
    yield* plugins.activate([])
    expect((yield* models.goStatus()).status).toBe("disconnected")
  }),
)

it.effect("a late response cannot cross an observed A/B/A change without credential events", () =>
  Effect.gen(function* () {
    const { open, ctx, server, requests } = yield* fixture
    let value = key("alpha")
    Object.assign(ctx.integration.connection, { resolve: () => Effect.succeed(value) })
    const old = Promise.withResolvers<Response>()
    server.answer = () => old.promise
    const view = yield* open()
    expect(requests).toHaveLength(1)
    server.answer = () => success("second")
    value = key("beta")
    yield* view.status()
    yield* eventually(Effect.sync(view.allowed), (ids) => !!ids?.has("second"))
    server.answer = () => success("fresh")
    value = key("alpha")
    yield* view.status()
    yield* eventually(Effect.sync(view.allowed), (ids) => !!ids?.has("fresh"))
    old.resolve(success("obsolete"))
    yield* drain
    expect(requests).toHaveLength(3)
    expect([...view.allowed()!]).toEqual(["fresh"])
    const records = yield* ctx.storage.scan({ prefix: "go-models:" })
    expect(JSON.stringify(records)).not.toContain("obsolete")
  }),
)
