import fs from "node:fs/promises"
import path from "node:path"
import { eventually } from "../../core/test/lib/eventually"
import { expect } from "bun:test"
import { OpenCode } from "@opencode/client/promise"
import { Effect } from "effect"
import { tmpdir } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { serveRoutes } from "./fixture/routes"

const connect = (server: Effect.Success<ReturnType<typeof serveRoutes>>) =>
  OpenCode.make({
    baseUrl: "http://opencode.local",
    fetch: Object.assign((input: RequestInfo | URL, init?: RequestInit) => server.handler(new Request(input, init)), {
      preconnect: fetch.preconnect,
    }),
  })

it.live("exposes Go plan status without credentials and ignores stale retry requests", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("go-status-")))
    const server = yield* serveRoutes({
      database: { path: ":memory:" },
      config: { directory: tmp.path },
      fs: { filewatcher: false },
      models: { fetch: false },
    })
    const location = { directory: tmp.path }
    const api = connect(server)
    const model = api.experimental.model
    const { data } = yield* eventually(
      Effect.promise(() => model.goStatus({ location })),
      (r) => r.data.status === "disconnected",
    )
    expect(data).toEqual({ status: "disconnected", generation: expect.any(String) })
    const retry = yield* Effect.promise(() => model.retryGo({ location, generation: "obsolete" }))
    expect(retry.data).toEqual(data)
    const url = new URL("/api/experimental/model/go/retry", "http://opencode.local")
    url.searchParams.set("location[directory]", tmp.path)
    const invalid = yield* Effect.promise(() =>
      server.fetch(url, { method: "POST", body: "{}", headers: { "content-type": "application/json" } }),
    )
    expect(invalid.status).toBe(400)
  }),
)

// Exercise the generated client against one running server. No request leaves the fixture.
it.live("retries a refused Go plan once across locations without exposing a previous account", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("go-retry-")))
    const first = { directory: tmp.path }
    const second = { directory: path.join(tmp.path, "other") }
    yield* Effect.promise(() => fs.mkdir(second.directory))
    let calls = 0
    const gate = Promise.withResolvers<void>()
    yield* Effect.addFinalizer(() => Effect.sync(() => gate.resolve()))
    const server = yield* serveRoutes({
      database: { path: ":memory:" },
      config: { directory: tmp.path },
      fs: { filewatcher: false },
      models: { fetch: false },
      fetch: async (input, init) => {
        const req = new Request(input, init)
        if (req.url !== "https://go.invalid/zen/go/v1/models") return Response.json({})
        calls++
        if (calls === 1) return new Response(null, { status: 403 })
        await gate.promise
        return Response.json({ data: [] })
      },
    })
    yield* server.pluginsLoaded(first.directory)
    const api = connect(server)
    const model = api.experimental.model
    const status = (location: typeof first) => Effect.promise(async () => (await model.goStatus({ location })).data)
    const before = yield* status(first)
    yield* Effect.promise(() =>
      api.credential.create({
        integrationID: "opencode-go",
        value: { type: "key", key: "fixture-only", metadata: { server: "https://go.invalid" } },
      }),
    )
    const denied = yield* eventually(status(first), (s) => s.status === "unauthorized")
    // First request in this location must not claim a connected account is disconnected.
    expect((yield* status(second)).status).not.toBe("disconnected")
    const other = yield* eventually(status(second), (s) => s.status === "unauthorized")
    expect(denied.generation).not.toBe(before.generation)
    expect(JSON.stringify(denied)).not.toContain("fixture-only")
    expect(calls).toBe(1)
    const obsolete = yield* Effect.promise(() => model.retryGo({ location: first, generation: before.generation }))
    expect(obsolete.data.status).toBe("unauthorized")
    expect(calls).toBe(1)
    const trigger = (location: typeof first, generation: string) => model.retryGo({ location, generation })
    yield* Effect.promise(() => Promise.all([trigger(first, denied.generation), trigger(second, other.generation)]))
    yield* eventually(
      Effect.sync(() => calls),
      (n) => n >= 2,
    )
    gate.resolve()
    for (const location of [first, second]) {
      const ok = yield* eventually(status(location), (s) => s.status === "confirmed")
      expect(ok.confirmedAt).toBeNumber()
      const list = yield* Effect.promise(() => api.model.list({ location, includeDisabled: true }))
      expect(list.data.some((m) => m.providerID === "opencode-go")).toBeFalse()
    }
    expect(calls).toBe(2)
  }),
)

it.live("reopens the Go allowlist from SQLite but never restores a rejected plan", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("go-reopen-")))
    const location = { directory: tmp.path }
    yield* Effect.promise(() =>
      fs.writeFile(
        path.join(tmp.path, "opencode.json"),
        JSON.stringify({
          providers: { "opencode-go": { models: { kept: {}, hidden: {} } } },
        }),
      ),
    )
    let confirmedAt: number | undefined
    // Tear down the entire server, including KV and credentials, between starts.
    for (const stage of ["confirmed", "stale", "denied", "offline"] as const) {
      yield* Effect.scoped(
        Effect.gen(function* () {
          const gate = Promise.withResolvers<void>()
          let started = false
          const server = yield* serveRoutes({
            database: { path: path.join(tmp.path, "go.sqlite") },
            config: { directory: tmp.path },
            fs: { filewatcher: false },
            models: { fetch: false },
            fetch: async (input, init) => {
              if (new Request(input, init).url !== "https://go.invalid/zen/go/v1/models") return Response.json({})
              if (stage === "confirmed") return Response.json({ data: [{ id: "kept" }] })
              if (stage === "denied") return new Response(null, { status: 401 })
              if (stage === "stale") {
                started = true
                await gate.promise
              }
              throw new TypeError("offline")
            },
          })
          yield* Effect.addFinalizer(() => Effect.sync(() => gate.resolve()))
          const api = connect(server)
          if (stage === "confirmed")
            yield* Effect.promise(() =>
              api.credential.create({
                integrationID: "opencode-go",
                value: { type: "key", key: "fixture-only", metadata: { server: "https://go.invalid" } },
              }),
            )
          yield* server.pluginsLoaded(tmp.path)
          const readStatus = Effect.promise(async () => (await api.experimental.model.goStatus({ location })).data)
          const visible = Effect.promise(async () => {
            const list = await api.model.list({ location })
            return list.data.filter((m) => m.providerID === "opencode-go").map((m) => m.id)
          })
          if (stage === "stale") {
            // While the first refresh is blocked, the saved plan must already be usable without an outage warning.
            yield* eventually(Effect.sync(() => started), Boolean)
            const pending = yield* readStatus
            expect(pending.status).toBe("checking")
            expect(pending.confirmedAt).toBe(confirmedAt)
            expect(yield* visible).toEqual(["kept"])
            gate.resolve()
          }
          const expected = stage === "denied" || stage === "offline" ? "unauthorized" : stage
          const status = yield* eventually(readStatus, (s) => s.status === expected)
          if (stage === "confirmed") {
            expect(status.confirmedAt).toBeNumber()
            confirmedAt = status.confirmedAt
          }
          if (stage === "stale") expect(status.confirmedAt).toBe(confirmedAt)
          const list = yield* Effect.promise(() => api.model.list({ location, includeDisabled: true }))
          expect(list.data.filter((m) => m.providerID === "opencode-go").map((m) => m.id)).toEqual(
            expected === "unauthorized" ? [] : ["kept"],
          )
        }),
      )
    }
  }),
)
