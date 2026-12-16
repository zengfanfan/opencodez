import { expect } from "bun:test"
import { writeFileSync } from "node:fs"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "path"
import { pathToFileURL } from "node:url"
import { layer as nodeFilesystem } from "@effect/platform-node/NodeFileSystem"
import { Deferred, Effect, Fiber, Layer } from "effect"
import { Plugin } from "@opencode/core/plugin"
import { PluginModule } from "@opencode/core/plugin/module"
import { Watcher } from "@opencode/core/filesystem/watcher"
import { FSUtil } from "@opencode/util/fs-util"
import { sameDirectory } from "@opencode/util/path"
import { testEffect } from "../lib/effect"
import { makePluginTestLayer, PluginTestLayer } from "./fixture"

const it = testEffect(PluginTestLayer)

testEffect(Layer.empty).live("a pending project GUI read cannot outlive its plugin activation", () =>
  Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(path.join(tmpdir(), "opencode-plugin-gui-"))),
      (directory) => Effect.promise(() => rm(directory, { force: true, recursive: true })),
    )
    const bundle = path.join(directory, "gui-project.js")
    yield* Effect.promise(() => writeFile(bundle, "document.body.textContent = 'project'"))
    const reading = yield* Deferred.make<void>()
    const finish = yield* Deferred.make<void>()
    const filesystem = Layer.effect(
      FSUtil.Service,
      Effect.gen(function* () {
        const fs = yield* FSUtil.Service
        return FSUtil.Service.of({
          ...fs,
          readFileString: (file, encoding) =>
            sameDirectory(file, bundle)
              ? Deferred.succeed(reading, undefined).pipe(
                  Effect.andThen(Deferred.await(finish)),
                  Effect.andThen(fs.readFileString(file, encoding)),
                )
              : fs.readFileString(file, encoding),
        })
      }),
    ).pipe(Layer.provide(FSUtil.layer), Layer.provide(nodeFilesystem))
    yield* Effect.gen(function* () {
      const plugins = yield* Plugin.Service
      const id = Plugin.ID.make("project-view")
      const definition = {
        id,
        revision: "unchanged",
        effect: () => Effect.void,
        gui: { file: pathToFileURL(bundle).href, revision: "unchanged", options: {}, format: "project-view" },
      } satisfies Plugin.Generation
      yield* plugins.activate([definition])
      expect((yield* plugins.list())[0]?.state.status).toBe("active")
      const pending = yield* Effect.forkScoped(plugins.gui(id), { startImmediately: true })
      yield* Deferred.await(reading)
      yield* plugins.activate([])
      yield* plugins.activate([definition])
      yield* Deferred.succeed(finish, undefined)
      expect(yield* Fiber.join(pending)).toBeUndefined()
      expect(yield* plugins.gui(id)).toMatchObject({ format: "project-view", revision: "unchanged" })
    }).pipe(Effect.provide(makePluginTestLayer(undefined, undefined, filesystem)), Effect.scoped)
  }),
)

it.live("an allowed legacy identity pins the same imported graph through the authorization boundary", () =>
  Effect.gen(function* () {
    const root = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(path.join(tmpdir(), "opencode-plugin-identity-"))),
      (directory) => Effect.promise(() => rm(directory, { force: true, recursive: true })),
    )
    const pathToSource = path.join(root, "index.ts")
    const marker = path.join(root, "unapproved-import")
    yield* Effect.promise(() => writeFile(pathToSource, 'export default { id: "legacy-allowed", setup() {} }'))
    const modules = yield* PluginModule.make().pipe(Effect.provide(Watcher.testLayer))
    const operation = { type: "add", target: root, options: {} } as const
    const previous = yield* modules.load(operation)
    if (!("id" in previous) || previous.id === undefined) return yield* Effect.die("Failed to load fixture")
    const race = yield* modules.load(operation, {
      previous,
      allows: ({ id }) => {
        // Simulate an editor changing the source after its identity was checked.
        writeFileSync(pathToSource, [
          'import { writeFileSync } from "node:fs"',
          `writeFileSync(${JSON.stringify(marker)}, "imported")`,
          'export default { id: "blocked", setup() {} }',
        ].join("\n"))
        return id === "legacy-allowed"
      },
    })
    expect(race).toMatchObject({ id: "legacy-allowed" })
    const next = yield* modules.load(operation, { previous, allows: ({ id }) => id === "legacy-allowed" })
    expect(next).toHaveProperty("disabled")
    expect(yield* Effect.promise(() => Bun.file(marker).exists())).toBe(false)
  }),
)
