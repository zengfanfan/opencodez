import { describe, expect } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { Effect } from "effect"
import { Config } from "@opencode/core/config"
import { Command } from "@opencode/core/command"
import { Watcher } from "@opencode/core/filesystem/watcher"
import { LocationServiceMap } from "@opencode/core/location-services"
import { Location } from "@opencode/core/location"
import { Plugin } from "@opencode/core/plugin"
import { AbsolutePath } from "@opencode/core/schema"
import { tmpdirScoped } from "../fixture/tmpdir"
import { greeter, it, settleEffect } from "./supervisor-fixture"

describe("Project plugin enablement", () => {
  it.live("project plugin stays unimported in A and serves the scoped GUI bundle in B", () =>
    Effect.gen(function* () {
      const directory = yield* tmpdirScoped()
      const locations = yield* LocationServiceMap.Service
      const make = (name: string, enabled: boolean) =>
        Effect.promise(async () => {
          const project = path.join(directory.path, name)
          const root = path.join(project, "external")
          const marker = path.join(project, "imported")
          await Bun.write(
            path.join(root, "package.json"),
            JSON.stringify({
              opencode: { projectPlugin: { version: 1, id: "greeter" } },
            }),
          )
          await Bun.write(path.join(root, "gui-project.js"), `window.pluginOptions = "${name}"`)
          await Bun.write(
            path.join(root, "index.ts"),
            [
              'import { writeFileSync } from "node:fs"',
              `writeFileSync(${JSON.stringify(marker)}, "loaded")`,
              greeter(`greet-${name}`),
            ].join("\n"),
          )
          await Bun.write(
            path.join(project, ".opencode", "opencode.json"),
            JSON.stringify({
              plugins: [{ toggle: { id: "greeter", enabled } }, { package: root, options: { name } }],
            }),
          )
          return { marker, root, ref: Location.Ref.make({ directory: AbsolutePath.make(project) }) }
        })
      const a = yield* make("a", false)
      const b = yield* make("b", true)
      const id = Plugin.ID.make("greeter")
      yield* Effect.gen(function* () {
        const plugins = yield* Plugin.Service
        const config = yield* Config.Service
        const commands = yield* Command.Service
        yield* plugins.awaitActivation
        expect((yield* plugins.list()).find((plugin) => plugin.id === id)).toMatchObject({
          state: { status: "disabled" },
          enablement: { globalEnabled: true, projectEnabled: false },
        })
        expect(yield* plugins.gui(id)).toBeUndefined()
        expect(yield* Effect.promise(() => Bun.file(a.marker).exists())).toBe(false)

        const projectID = (yield* Location.Service).project.id
        yield* config.update!({ plugin: { id, enabled: true, source: a.root, projectID } })
        yield* settleEffect(commands.get("greet-a").pipe(Effect.map(Boolean)))
        expect(yield* plugins.gui(id)).toMatchObject({
          format: "project-view",
          code: 'window.pluginOptions = "a"',
          options: { name: "a" },
        })
      }).pipe(Effect.provide(locations.get(a.ref)), Effect.scoped)
      yield* Effect.gen(function* () {
        const plugins = yield* Plugin.Service
        const commands = yield* Command.Service
        yield* plugins.awaitActivation
        expect(yield* commands.get("greet-b")).toBeDefined()
        expect(yield* commands.get("greet-a")).toBeUndefined()
        expect(yield* plugins.gui(id)).toMatchObject({
          format: "project-view",
          code: 'window.pluginOptions = "b"',
          options: { name: "b" },
        })
      }).pipe(Effect.provide(locations.get(b.ref)), Effect.scoped)
    }),
  )

  it.live("global plugin disable prevents a cold project declaration with the same static ID from importing", () =>
    Effect.gen(function* () {
      const directory = yield* tmpdirScoped()
      const locations = yield* LocationServiceMap.Service
      const bootstrap = path.join(directory.path, "bootstrap")
      yield* Effect.promise(() => fs.mkdir(bootstrap, { recursive: true }))
      const id = Plugin.ID.make("greeter")
      yield* Effect.gen(function* () {
        const config = yield* Config.Service
        const scope = (yield* config.entries()).find(
          (entry) => entry.type === "directory" && config.pluginScope?.(entry) === "global",
        )
        if (scope?.type !== "directory") return yield* Effect.die("Missing fixture global config")
        const file = path.join(scope.path, "opencode.jsonc")
        yield* config.update!({ plugin: { id, enabled: false, source: "old-greeter-package" } })
        yield* settleEffect(
          Effect.promise(async () =>
            (
              await Bun.file(file)
                .text()
                .catch(() => "")
            ).includes(id),
          ),
        )
      }).pipe(
        Effect.provide(locations.get(Location.Ref.make({ directory: AbsolutePath.make(bootstrap) }))),
        Effect.scoped,
      )
      const project = path.join(directory.path, "project")
      const source = path.join(project, "new-source")
      const marker = path.join(project, "imported")
      const alias = path.join(project, "alias-with-no-static-identity")
      const aliasMarker = path.join(project, "alias-imported")
      yield* Effect.promise(async () => {
        await Bun.write(
          path.join(source, "package.json"),
          JSON.stringify({
            opencode: { projectPlugin: { version: 1, id } },
          }),
        )
        await Bun.write(
          path.join(source, "index.ts"),
          [
            'import { writeFileSync } from "node:fs"',
            `writeFileSync(${JSON.stringify(marker)}, "loaded")`,
            greeter("greet-project"),
          ].join("\n"),
        )
        await Bun.write(
          path.join(alias, "index.ts"),
          [
            'import { writeFileSync } from "node:fs"',
            `writeFileSync(${JSON.stringify(aliasMarker)}, "loaded")`,
            greeter("greet-alias"),
          ].join("\n"),
        )
        await Bun.write(
          path.join(project, "opencode.json"),
          JSON.stringify({
            plugins: [source, alias, { toggle: { id, enabled: true } }],
          }),
        )
      })
      yield* Effect.gen(function* () {
        const plugins = yield* Plugin.Service
        const commands = yield* Command.Service
        yield* plugins.awaitActivation
        expect((yield* plugins.list()).find((plugin) => plugin.id === id)).toMatchObject({
          source: { type: "local", path: source },
          state: { status: "disabled" },
          enablement: { globalEnabled: false, projectEnabled: true },
        })
        expect(yield* commands.get("greet-project")).toBeUndefined()
        expect(yield* commands.get("greet-alias")).toBeUndefined()
        expect(yield* Effect.promise(() => Bun.file(marker).exists())).toBe(false)
        expect(yield* Effect.promise(() => Bun.file(aliasMarker).exists())).toBe(false)
      }).pipe(
        Effect.provide(locations.get(Location.Ref.make({ directory: AbsolutePath.make(project) }))),
        Effect.scoped,
      )
    }),
  )

  it.live("cold desktop discovery keeps a sibling active with an official disable entry", () =>
    Effect.gen(function* () {
      const directory = yield* tmpdirScoped()
      const locations = yield* LocationServiceMap.Service
      const marker = path.join(directory.path, "disabled-imported")
      yield* Effect.promise(async () => {
        for (const id of ["first", "second"]) {
          const root = path.join(directory.path, id)
          await Bun.write(path.join(root, "package.json"), JSON.stringify({ name: id }))
          await Bun.write(path.join(root, "gui-experimental.js"), "module.exports = {}")
          await Bun.write(
            path.join(root, "index.ts"),
            [
              'import { writeFileSync } from "node:fs"',
              id === "first" ? `writeFileSync(${JSON.stringify(marker)}, "loaded")` : "",
              `export default { id: "${id}", setup() {} }`,
            ].join("\n"),
          )
        }
        await Bun.write(
          path.join(directory.path, "opencode.json"),
          JSON.stringify({ plugins: ["./first", "./second", "-first"] }),
        )
      })
      yield* Effect.gen(function* () {
        const plugins = yield* Plugin.Service
        yield* plugins.awaitActivation
        const rows = yield* plugins.list()
        expect(rows.find((row) => row.id === "first")?.state.status).toBe("disabled")
        expect(rows.find((row) => row.id === "second")?.state.status).toBe("active")
        expect(yield* Effect.promise(() => Bun.file(marker).exists())).toBe(false)
      }).pipe(
        Effect.provide(locations.get(Location.Ref.make({ directory: AbsolutePath.make(directory.path) }))),
        Effect.scoped,
      )
    }),
  )

  it.live("rechecks a legacy plugin's identity when its dependency changes beneath an existing source", () =>
    Effect.gen(function* () {
      const directory = yield* tmpdirScoped()
      const root = path.join(directory.path, "external")
      const dependency = path.join(root, "identity.ts")
      const marker = path.join(directory.path, "changed-module-imported")
      const locations = yield* LocationServiceMap.Service
      const watcher = yield* Watcher.Test
      yield* Effect.promise(async () => {
        await Bun.write(path.join(directory.path, "opencode.json"), JSON.stringify({ plugins: [root] }))
        await Bun.write(dependency, 'export const id = "legacy-allowed"')
        await Bun.write(
          path.join(root, "index.ts"),
          ['import { id } from "./identity.ts"', "export default {id, setup() {}}"].join("\n"),
        )
      })
      yield* Effect.gen(function* () {
        const config = yield* Config.Service
        const plugins = yield* Plugin.Service
        yield* plugins.awaitActivation
        expect((yield* plugins.list()).find((plugin) => plugin.id === "legacy-allowed")?.state.status).toBe("active")
        yield* config.update!({ plugin: { id: "disabled-id", enabled: false, source: "disabled-package" } })
        yield* settleEffect(
          plugins
            .list()
            .pipe(
              Effect.map((list) =>
                list.some((plugin) => plugin.id === "disabled-id" && plugin.state.status === "disabled"),
              ),
            ),
        )
        expect((yield* plugins.list()).find((plugin) => plugin.id === "legacy-allowed")?.state.status).toBe("active")

        yield* Effect.promise(() =>
          Bun.write(
            dependency,
            [
              'import { writeFileSync } from "node:fs"',
              `writeFileSync(${JSON.stringify(marker)}, "imported")`,
              'export const id = "disabled-id"',
            ].join("\n"),
          ),
        )
        yield* watcher.emit({ path: dependency, type: "update" })
        yield* settleEffect(
          plugins
            .list()
            .pipe(
              Effect.map((list) =>
                list.some(
                  (plugin) =>
                    plugin.source.type === "local" && plugin.source.path === root && plugin.state.status === "failed",
                ),
              ),
            ),
        )
        expect(yield* Effect.promise(() => Bun.file(marker).exists())).toBe(false)
      }).pipe(
        Effect.provide(locations.get(Location.Ref.make({ directory: AbsolutePath.make(directory.path) }))),
        Effect.scoped,
      )
    }),
  )
})
