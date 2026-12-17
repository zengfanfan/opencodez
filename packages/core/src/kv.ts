export * as KV from "./kv.js"

import { and, asc, eq, gt, gte, lt } from "drizzle-orm"
import { Context, Effect, Layer, Schema } from "effect"
import { Database } from "./database/database.js"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { KVTable } from "./kv/sql.js"

export type Value = Schema.Json

export interface Entry {
  readonly key: string
  readonly value: Value
}

export interface ScanOptions {
  readonly prefix: string
  readonly after?: string
  readonly limit?: number
}

export interface ScanResult {
  readonly entries: readonly Entry[]
  readonly next?: string
}

export interface Interface {
  readonly get: (key: string) => Effect.Effect<Value | undefined>
  readonly set: (key: string, value: Value, strict?: boolean) => Effect.Effect<void>
  readonly remove: (key: string) => Effect.Effect<void>
  readonly scan: (options: ScanOptions) => Effect.Effect<ScanResult>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/KV") {}

// One cache per database connection, so two databases in one process (tests, or a second location) never share values.
// The connection object is the identity: two layers over the same file get different connections, but each only ever
// serves its own layer, and reads still fall back to that database.
const caches = new WeakMap<object, Map<string, Value>>()

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const database = yield* Database.Service
    const db = database.db
    const cache = caches.get(db) ?? new Map<string, Value>()
    caches.set(db, cache)
    // Reads are memory-first: the table is small and read on hot paths (a plugin's state, the search provider, the
    // model list), so a database round trip per read is wasted work. Writes reach the database before returning, so a
    // caller that writes and then reads through another connection finds the value; a caller that must not wait for
    // the disk runs the whole write in the background instead (see `ModelEnablement`). A failed write is logged and
    // leaves the value in memory, which is what the caller already sees.
    const persist = (key: string, value: Value | undefined, strict = false): Effect.Effect<void> =>
      Effect.suspend(() =>
        value === undefined
          ? db.delete(KVTable).where(eq(KVTable.key, key)).run()
          : db
              .insert(KVTable)
              .values({ key, value })
              .onConflictDoUpdate({ target: KVTable.key, set: { value, time_updated: Date.now() } })
              .run(),
      ).pipe(
        Effect.asVoid,
        Effect.catchCause((cause) =>
          strict
            ? Effect.die(new Error("KV persistence failed"))
            : Effect.logWarning("failed to persist a KV write", { key, cause }),
        ),
      )
    return Service.of({
      get: Effect.fn("KV.get")(function* (key) {
        const cached = cache.get(key)
        if (cached !== undefined) return cached
        const value = (yield* db
          .select({ value: KVTable.value })
          .from(KVTable)
          .where(eq(KVTable.key, key))
          .get()
          .pipe(Effect.orDie))?.value
        if (value !== undefined) cache.set(key, value)
        return value
      }),
      set: Effect.fn("KV.set")(function* (key, value, strict) {
        cache.set(key, value)
        yield* persist(key, value, strict)
      }),
      remove: Effect.fn("KV.remove")(function* (key) {
        cache.delete(key)
        yield* persist(key, undefined)
      }),
      scan: Effect.fn("KV.scan")(function* (options) {
        // A scan reads a whole range, so it goes to the database and ignores the per-key cache. A write that this
        // process moved to the background (see `ModelEnablement`) is therefore not visible here until it lands.
        const limit = Number.isNaN(options.limit) ? 100 : Math.min(Math.max(Math.floor(options.limit ?? 100), 1), 1000)
        const end = prefixEnd(options.prefix)
        const rows = yield* db
          .select({ key: KVTable.key, value: KVTable.value })
          .from(KVTable)
          .where(
            and(
              options.prefix === "" ? undefined : gte(KVTable.key, options.prefix),
              end === undefined ? undefined : lt(KVTable.key, end),
              options.after === undefined ? undefined : gt(KVTable.key, options.after),
            ),
          )
          .orderBy(asc(KVTable.key))
          .limit(limit + 1)
          .all()
          .pipe(Effect.orDie)
        const merged = new Map<string, Value>()
        for (const row of rows) merged.set(row.key, row.value)
        const all = [...merged]
          .filter(([key]) => options.prefix === "" || key.startsWith(options.prefix))
          .filter(([key]) => end === undefined || key < end)
          .filter(([key]) => options.after === undefined || key > options.after)
          .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        const entries = all.slice(0, limit).map(([key, value]) => ({ key, value }))
        if (all.length <= limit) return { entries }
        return { entries, next: entries[entries.length - 1].key }
      }),
    })
  }),
)

function prefixEnd(prefix: string) {
  const points = Array.from(prefix)
  const index = points.findLastIndex((value) => value.codePointAt(0)! < 0x10ffff)
  if (index < 0) return undefined
  return `${points.slice(0, index).join("")}${String.fromCodePoint(points[index].codePointAt(0)! + 1)}`
}

export const node = makeGlobalNode({ service: Service, layer, deps: [Database.node] })
