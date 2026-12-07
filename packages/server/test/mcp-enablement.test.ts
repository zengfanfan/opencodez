import { expect } from "bun:test"
import { OpenCode } from "@opencode/client/promise"
import { Effect, Schedule } from "effect"
import fs from "node:fs/promises"
import path from "node:path"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { serveRoutes } from "./fixture/routes"

it.live("remembers both MCP switch choices per location and keeps ordinary connections temporary", () =>
  Effect.gen(function* () {
    const tmp = yield* tmpdirScoped("opencode-mcp-enablement-")
    const first = { directory: path.join(tmp.path, "first") }
    const second = { directory: path.join(tmp.path, "second") }
    const config = (disabled: boolean) =>
      "// This file is user-managed\n" +
      JSON.stringify({
        mcp: {
          servers: {
            example: {
              type: "local",
              command: [
                process.execPath,
                path.join(import.meta.dir, "fixture", "mcp-starts.cjs"),
                path.join(tmp.path, "starts"),
              ],
              disabled,
            },
          },
        },
      })
    yield* Effect.promise(async () => {
      await fs.mkdir(first.directory)
      await fs.mkdir(second.directory)
      await fs.writeFile(path.join(first.directory, "opencode.jsonc"), config(false))
      await fs.writeFile(path.join(second.directory, "opencode.jsonc"), config(true))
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
        fetch: Object.assign(
          (input: RequestInfo | URL, init?: RequestInit) => server.handler(new Request(input, init)),
          {
            preconnect: fetch.preconnect,
          },
        ),
      })
    const status = (api: ReturnType<typeof connect>, location: { directory: string }) =>
      Effect.promise(
        async () => (await api.mcp.list({ location })).data.find((item) => item.name === "example")?.status,
      ).pipe(
        Effect.repeat({
          while: (value) => !value || value.status === "pending",
          schedule: Schedule.spaced("25 millis"),
        }),
        Effect.timeout("5 seconds"),
      )

    yield* Effect.scoped(
      Effect.gen(function* () {
        const server = yield* serveRoutes(options)
        const api = connect(server)
        yield* server.pluginsLoaded(first.directory)
        yield* server.pluginsLoaded(second.directory)
        expect(yield* status(api, first)).toEqual({ status: "connected" })
        expect(yield* status(api, second)).toEqual({ status: "disabled" })

        yield* Effect.promise(() =>
          api.experimental.mcp.disconnect({ server: "example", location: first, persist: true }),
        )
        yield* Effect.promise(() =>
          api.experimental.mcp.connect({ server: "example", location: second, persist: true }),
        )
        expect(yield* status(api, first)).toEqual({ status: "disabled" })
        expect(yield* status(api, second)).toEqual({ status: "connected" })

        yield* Effect.promise(() => api.experimental.mcp.connect({ server: "example", location: first }))
        yield* Effect.promise(() =>
          api.experimental.mcp.disconnect({ server: "example", location: second, persist: false }),
        )
        expect(yield* status(api, first)).toEqual({ status: "connected" })
        expect(yield* status(api, second)).toEqual({ status: "disabled" })
      }),
    )

    yield* Effect.scoped(
      Effect.gen(function* () {
        const server = yield* serveRoutes(options)
        const api = connect(server)
        yield* server.pluginsLoaded(first.directory)
        yield* server.pluginsLoaded(second.directory)
        expect(yield* status(api, first)).toEqual({ status: "disabled" })
        expect(yield* status(api, second)).toEqual({ status: "connected" })
      }),
    )
    expect(yield* Effect.promise(() => fs.readFile(path.join(first.directory, "opencode.jsonc"), "utf8"))).toBe(
      config(false),
    )
    expect(yield* Effect.promise(() => fs.readFile(path.join(second.directory, "opencode.jsonc"), "utf8"))).toBe(
      config(true),
    )
  }),
)
