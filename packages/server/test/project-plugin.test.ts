import fs from "node:fs/promises"
import path from "node:path"
import { expect } from "bun:test"
import { Location } from "@opencode/schema/location"
import { Plugin } from "@opencode/schema/plugin"
import { Effect, Schedule, Schema } from "effect"
import { tmpdir } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { startServer } from "./fixture/server"

it.live("only the enabled project can load its desktop bundle for a shared plugin id", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("project-plugin-api-")))
    const global = path.join(tmp.path, "global")
    const a = path.join(tmp.path, "a")
    const b = path.join(tmp.path, "b")
    const id = "probe"
    yield* Effect.promise(async () => {
      await fs.mkdir(global)
      await Promise.all(
        [
          [a, "Project A"],
          [b, "Project B"],
        ].map(async ([directory, label]) => {
          const plugin = path.join(directory, "extension")
          await fs.mkdir(plugin, { recursive: true })
          await Promise.all([
            fs.writeFile(
              path.join(plugin, "package.json"),
              JSON.stringify({ opencode: { projectPlugin: { version: 1, id } } }),
            ),
            fs.writeFile(path.join(plugin, "gui-project.js"), `document.title = ${JSON.stringify(label)}`),
            fs.writeFile(
              path.join(directory, "opencode.jsonc"),
              JSON.stringify({ plugins: [{ package: "./extension", options: { label } }] }),
            ),
          ])
        }),
      )
    })

    const server = yield* startServer(global)
    const request = (directory: string, route: string, init?: RequestInit) => {
      const url = new URL(route, server.base)
      url.searchParams.set("location[directory]", directory)
      return Effect.promise(() => fetch(url, { ...init, headers: { ...server.headers, ...init?.headers } }))
    }
    const inventory = (directory: string) =>
      Effect.gen(function* () {
        const response = yield* request(directory, "/api/plugin")
        expect(response.status).toBe(200)
        const result = yield* Effect.promise(() => response.json())
        return Schema.decodeUnknownSync(Location.response(Schema.Array(Plugin.Info)))(result).data
      })
    const waitForState = (directory: string, status: Plugin.State["status"], enablement?: Plugin.Enablement) =>
      Effect.gen(function* () {
        const row = (yield* inventory(directory)).find(
          (entry) =>
            entry.id === id &&
            entry.state.status === status &&
            (!enablement ||
              (entry.enablement?.globalEnabled === enablement.globalEnabled &&
                entry.enablement.projectEnabled === enablement.projectEnabled)),
        )
        if (!row) return yield* Effect.fail(new Error(`Plugin never became ${status} in ${directory}`))
        return row
      }).pipe(Effect.retry({ times: 128, schedule: Schedule.spaced("25 millis") }))
    const bundle = (directory: string) => request(directory, `/api/plugin/gui?id=${id}`)
    const decodeBundle = Schema.decodeUnknownSync(Location.response(Plugin.GuiBundle))

    const [activeA, activeB] = yield* Effect.all([waitForState(a, "active"), waitForState(b, "active")], {
      concurrency: 2,
    })
    expect(activeA.features.projectGui).toBe(true)
    expect(activeB.features.projectGui).toBe(true)
    const [bundleA, bundleB] = yield* Effect.all([bundle(a), bundle(b)])
    expect(bundleA.status).toBe(200)
    expect(bundleB.status).toBe(200)
    const viewA = decodeBundle(yield* Effect.promise(() => bundleA.json())).data
    const viewB = decodeBundle(yield* Effect.promise(() => bundleB.json())).data
    expect(viewA).toMatchObject({ format: "project-view", options: { label: "Project A" } })
    expect(viewB).toMatchObject({ format: "project-view", options: { label: "Project B" } })
    expect(viewA.revision).not.toBe(viewB.revision)

    const update = (directory: string, enabled: boolean, projectID?: Location.PublicInfo["project"]["id"]) =>
      Effect.gen(function* () {
        const response = yield* request(directory, "/api/experimental/config", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ plugin: { id, enabled, projectID } }),
        })
        if (response.status !== 204)
          throw new Error(`Plugin switch returned ${response.status}: ${yield* Effect.promise(() => response.text())}`)
      })
    const projectID = (directory: string) =>
      Effect.gen(function* () {
        const response = yield* request(directory, "/api/location")
        return Schema.decodeUnknownSync(Location.PublicInfo)(yield* Effect.promise(() => response.json())).project.id
      })
    const [projectA, projectB] = yield* Effect.all([projectID(a), projectID(b)])
    yield* update(a, false, projectA)
    expect((yield* waitForState(a, "disabled")).enablement).toMatchObject({
      globalEnabled: true,
      projectEnabled: false,
    })
    expect((yield* bundle(a)).status).toBe(404)

    const remaining = yield* bundle(b)
    expect(remaining.status).toBe(200)
    expect(decodeBundle(yield* Effect.promise(() => remaining.json())).data).toEqual(viewB)

    yield* update(global, false)
    expect((yield* waitForState(b, "disabled")).enablement).toMatchObject({
      globalEnabled: false,
      projectEnabled: true,
    })
    yield* update(b, false, projectB)
    yield* update(a, true, projectA)
    yield* waitForState(a, "disabled", { globalEnabled: false, projectEnabled: true })
    expect((yield* bundle(a)).status).toBe(404)

    yield* update(global, true)
    const recovered = yield* waitForState(a, "active")
    expect(recovered.enablement).toMatchObject({ globalEnabled: true, projectEnabled: true })
    yield* waitForState(b, "disabled", { globalEnabled: true, projectEnabled: false })
    expect((yield* bundle(b)).status).toBe(404)
  }),
)
