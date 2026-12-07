import { describe, expect } from "bun:test"
import { eq } from "drizzle-orm"
import { Effect } from "effect"
import { Database } from "@opencode/core/database/database"
import { KV } from "@opencode/core/kv"
import { KVTable } from "@opencode/core/kv/sql"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { testEffect } from "./lib/effect"

const it = testEffect(LayerNode.compile(LayerNode.group([KV.node, Database.node])))

describe("KV", () => {
  it.effect("stores, replaces, and removes JSON values", () =>
    Effect.gen(function* () {
      const kv = yield* KV.Service
      expect(yield* kv.get("wellknown:sources")).toBeUndefined()

      yield* kv.set("wellknown:sources", ["https://example.com"])
      expect(yield* kv.get("wellknown:sources")).toEqual(["https://example.com"])

      yield* kv.set("wellknown:sources", ["https://example.com", "https://example.org"])
      expect(yield* kv.get("wellknown:sources")).toEqual(["https://example.com", "https://example.org"])

      yield* kv.remove("wellknown:sources")
      yield* kv.remove("wellknown:sources")
      expect(yield* kv.get("wellknown:sources")).toBeUndefined()
    }),
  )

  it.effect("scans prefixes in deterministic pages", () =>
    Effect.gen(function* () {
      const kv = yield* KV.Service
      const prefix = "scan:%_:/雪/"
      yield* Effect.forEach(
        [
          [`${prefix}beta`, { order: 2 }],
          [`${prefix}alpha`, { order: 1 }],
          [`${prefix}éclair`, { order: 3 }],
          ["scan:other", { order: 0 }],
        ] as const,
        ([key, value]) => kv.set(key, value),
        { discard: true },
      )

      const first = yield* kv.scan({ prefix, limit: 2 })
      expect(first).toEqual({
        entries: [
          { key: `${prefix}alpha`, value: { order: 1 } },
          { key: `${prefix}beta`, value: { order: 2 } },
        ],
        next: `${prefix}beta`,
      })
      expect(yield* kv.scan({ prefix, after: first.next, limit: 2 })).toEqual({
        entries: [{ key: `${prefix}éclair`, value: { order: 3 } }],
      })
      expect(yield* kv.scan({ prefix: `${prefix}%_` })).toEqual({ entries: [] })
    }),
  )

  it.effect("defaults, normalizes, and caps scan limits", () =>
    Effect.gen(function* () {
      const kv = yield* KV.Service
      const prefix = "scan:limits/"
      yield* Effect.forEach(
        Array.from({ length: 1001 }, (_, index) => `${prefix}${index.toString().padStart(4, "0")}`),
        (key) => kv.set(key, key),
        { discard: true },
      )

      const defaultPage = yield* kv.scan({ prefix })
      expect(defaultPage.entries).toHaveLength(100)
      expect(defaultPage.next).toBe(`${prefix}0099`)

      const cappedPage = yield* kv.scan({ prefix, limit: 10_000 })
      expect(cappedPage.entries).toHaveLength(1000)
      expect(cappedPage.next).toBe(`${prefix}0999`)

      expect((yield* kv.scan({ prefix, limit: 2.9 })).entries).toHaveLength(2)
      expect((yield* kv.scan({ prefix, limit: 0 })).entries).toHaveLength(1)
      expect((yield* kv.scan({ prefix, limit: -10 })).entries).toHaveLength(1)
      expect((yield* kv.scan({ prefix, limit: Number.NaN })).entries).toHaveLength(100)
    }),
  )

  it.effect("serves a second read from memory instead of the database", () =>
    Effect.gen(function* () {
      const kv = yield* KV.Service
      const db = (yield* Database.Service).db
      yield* kv.set("cache:key", { value: 1 })

      // Remove the row behind the service's back. A read that still answers was served from memory; a read that goes
      // back to the database loses it.
      yield* db.delete(KVTable).where(eq(KVTable.key, "cache:key")).run().pipe(Effect.orDie)
      expect(yield* kv.get("cache:key")).toEqual({ value: 1 })
    }),
  )

  it.effect("round-trips a scalar value and forgets it on remove", () =>
    Effect.gen(function* () {
      const kv = yield* KV.Service
      yield* kv.set("cache:overwrite", "first")
      yield* kv.set("cache:overwrite", "second")
      expect(yield* kv.get("cache:overwrite")).toBe("second")
      yield* kv.remove("cache:overwrite")
      expect(yield* kv.get("cache:overwrite")).toBeUndefined()
    }),
  )

  it.effect("scans keys written synchronously by this process", () =>
    Effect.gen(function* () {
      const kv = yield* KV.Service
      const prefix = "cache:scan/"
      yield* kv.set(`${prefix}a`, 1)
      yield* kv.set(`${prefix}b`, 2)
      const page = yield* kv.scan({ prefix })
      expect(page.entries.map((entry) => entry.key)).toEqual([`${prefix}a`, `${prefix}b`])
    }),
  )

  it.effect("keeps the value and the caller when the row cannot be written", () =>
    Effect.gen(function* () {
      const kv = yield* KV.Service
      const db = (yield* Database.Service).db
      // A read-only connection fails the insert for the same reason a full disk or a locked file would: the write
      // reports a failure. The service must log it and still answer, because the caller already has the value.
      yield* db.run("PRAGMA query_only = ON").pipe(Effect.orDie)

      const exit = yield* kv.set("cache:read-only", "kept").pipe(Effect.exit)
      expect(exit._tag).toBe("Success")

      const row = yield* db
        .select({ value: KVTable.value })
        .from(KVTable)
        .where(eq(KVTable.key, "cache:read-only"))
        .get()
        .pipe(Effect.orDie)
      expect(row).toBeUndefined()
      expect(yield* kv.get("cache:read-only")).toBe("kept")

      yield* db.run("PRAGMA query_only = OFF").pipe(Effect.orDie)
    }),
  )
})
