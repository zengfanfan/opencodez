import fs from "node:fs/promises"
import path from "node:path"
import { expect } from "bun:test"
import { OpenCode } from "@opencode/client/promise"
import { Bus } from "@opencode/core/bus"
import { KV } from "@opencode/core/kv"
import { ModelEnablement } from "@opencode/core/model-enablement"
import { Context, Deferred, Effect } from "effect"
import { tmpdir } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { serveRoutes } from "./fixture/routes"

it.live("lists configured models filtered by type", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("opencode-model-endpoint-")))
    yield* Effect.promise(() =>
      fs.writeFile(
        path.join(tmp.path, "opencode.json"),
        JSON.stringify({
          providers: {
            custom: {
              package: "aisdk:@ai-sdk/openai-compatible",
              settings: { apiKey: "secret" },
              models: { chat: {} },
            },
          },
        }),
      ),
    )
    const server = yield* serveRoutes({
      database: { path: ":memory:" },
      config: { directory: tmp.path },
      fs: { filewatcher: false },
      models: { fetch: false },
    })
    yield* server.pluginsLoaded(tmp.path)
    const url = new URL("/api/model", "http://opencode.local")
    url.searchParams.set("location[directory]", tmp.path)
    const response = yield* Effect.promise(() => server.fetch(url))

    expect(response.status).toBe(200)
    const body: unknown = yield* Effect.promise(() => response.json())
    if (!isRecord(body) || !Array.isArray(body["data"])) throw new Error("Expected a model list response")
    expect(
      body["data"].some((model) => isRecord(model) && model["providerID"] === "custom" && model["id"] === "chat"),
    ).toBeTrue()

    url.searchParams.set("types", "image")
    const images = yield* Effect.promise(() => server.fetch(url))
    expect(images.status).toBe(200)
    const imageBody: unknown = yield* Effect.promise(() => images.json())
    if (!isRecord(imageBody) || !Array.isArray(imageBody["data"])) throw new Error("Expected a model list response")
    expect(imageBody["data"].some((model) => isRecord(model) && model["providerID"] === "custom")).toBeFalse()

    url.searchParams.append("types", "chat")
    const both = yield* Effect.promise(() => server.fetch(url))
    expect(both.status).toBe(200)
    const bothBody: unknown = yield* Effect.promise(() => both.json())
    if (!isRecord(bothBody) || !Array.isArray(bothBody["data"])) throw new Error("Expected a model list response")
    expect(bothBody["data"].some((model) => isRecord(model) && model["id"] === "chat")).toBeTrue()
  }),
)

it.live("shares model switches across directories and persists only the changes through restart", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("opencode-model-switch-")))
    const first = path.join(tmp.path, "first")
    const second = path.join(tmp.path, "second")
    const config = (models: Record<string, { disabled?: boolean }>) =>
      "// Keep this comment\n" +
      JSON.stringify({
        providers: {
          custom: { package: "aisdk:@ai-sdk/openai-compatible", settings: { apiKey: "fixture" }, models },
        },
      })
    const original = config({ shared: {}, legacy: { disabled: true } })
    yield* Effect.promise(async () => {
      await fs.mkdir(first)
      await fs.mkdir(second)
      await fs.writeFile(path.join(first, "opencode.jsonc"), original)
      await fs.writeFile(path.join(second, "opencode.jsonc"), config({ shared: {}, absentFromFirst: {} }))
    })
    const options = {
      database: { path: path.join(tmp.path, "store.sqlite") },
      config: { directory: tmp.path },
      fs: { filewatcher: false },
      models: { fetch: false },
    }
    const connect = (server: Effect.Success<ReturnType<typeof serveRoutes>>) =>
      OpenCode.make({
        baseUrl: "http://opencode.local",
        fetch: Object.assign((input: RequestInfo | URL, init?: RequestInit) => server.handler(new Request(input, init)), {
          preconnect: fetch.preconnect,
        }),
      })
    const status = (api: ReturnType<typeof connect>, directory: string, includeDisabled: boolean) =>
      Effect.promise(async () => {
        const list = await api.model.list({ location: { directory }, includeDisabled })
        return Object.fromEntries(
          list.data.filter((model) => model.providerID === "custom").map((model) => [model.id, model.disabled ?? false]),
        )
      })

    yield* Effect.scoped(
      Effect.gen(function* () {
        const server = yield* serveRoutes(options)
        const kv = Context.get(server.context, KV.Service)
        yield* kv.set(ModelEnablement.key, ["custom:absentFromFirst"])
      }),
    )

    yield* Effect.scoped(
      Effect.gen(function* () {
        const server = yield* serveRoutes(options)
        const api = connect(server)
        yield* server.pluginsLoaded(first)
        yield* server.pluginsLoaded(second)
        expect(yield* status(api, first, true)).toEqual({ shared: false, legacy: true })
        expect(yield* status(api, second, true)).toEqual({ shared: false, absentFromFirst: true })

        const bus = Context.get(server.context, Bus.Service)
        const announcement = yield* Deferred.make<void>()
        const events: string[] = []
        const unsubscribe = yield* bus.listen((event) => {
          events.push(event.type)
          if (event.type !== "model.updated" || event.location) return Effect.void
          return Deferred.succeed(announcement, undefined).pipe(Effect.asVoid)
        })
        yield* Effect.addFinalizer(() => unsubscribe)
        yield* Effect.promise(() =>
          api.experimental.model.enablement({
            location: { directory: first },
            changes: [
              { key: "custom:shared", disabled: true },
              { key: "custom:legacy", disabled: false },
            ],
          }),
        )
        expect(yield* status(api, first, true)).toEqual({ shared: true, legacy: false })
        expect(yield* status(api, second, true)).toEqual({ shared: true, absentFromFirst: true })
        expect(yield* status(api, second, false)).toEqual({})
        yield* Deferred.await(announcement).pipe(Effect.timeout("3 seconds"))
        expect(events).not.toContain("config.updated")

        // The second rapid request wins, and orderly shutdown drains any outstanding writes.
        for (const disabled of [false, true, false]) {
          yield* Effect.promise(() =>
            api.experimental.model.enablement({
              location: { directory: second },
              changes: [{ key: "custom:shared", disabled }],
            }),
          )
        }
      }),
    )

    yield* Effect.scoped(
      Effect.gen(function* () {
        const server = yield* serveRoutes(options)
        const api = connect(server)
        expect(yield* status(api, first, true)).toEqual({ shared: false, legacy: false })
        expect(yield* status(api, second, true)).toEqual({ shared: false, absentFromFirst: true })
      }),
    )
    expect(yield* Effect.promise(() => fs.readFile(path.join(first, "opencode.jsonc"), "utf8"))).toBe(original)
  }),
)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
