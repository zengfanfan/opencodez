import { describe, expect, setDefaultTimeout } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { Deferred, Effect, Fiber, Schedule } from "effect"
import { TestClock } from "effect/testing"
import { define } from "@opencode/plugin/effect/plugin"
import { Event } from "@opencode/schema/config"
import { Config } from "@opencode/core/config"
import { Integration } from "@opencode/core/integration"
import { Bus } from "@opencode/core/bus"
import { Command } from "@opencode/core/command"
import { Watcher } from "@opencode/core/filesystem/watcher"
import { LocationServiceMap } from "@opencode/core/location-services"
import { Location } from "@opencode/core/location"
import { Plugin } from "@opencode/core/plugin"
import { Rpc } from "@opencode/core/rpc"
import { SdkPlugins } from "@opencode/core/plugin/sdk"
import { AbsolutePath } from "@opencode/core/schema"
import { organizationPolicy } from "../fixture/policy"
import { tmpdirScoped } from "../fixture/tmpdir"
import { advance } from "../lib/clock"

import { greeter, it, npm, settle, settleEffect } from "./supervisor-fixture"

// Real Location boot with plugin-directory discovery, so local plugin files are loaded and reloaded.
setDefaultTimeout(30_000)

const failed = (plugins: Plugin.Interface) =>
  plugins.list().pipe(
    Effect.flatMap((inventory) => {
      const failure = inventory.find((plugin) => plugin.state.status === "failed" && plugin.source.type === "local")
      return failure ? Effect.succeed(failure) : Effect.fail("activation pending")
    }),
    Effect.retry({ times: 200, schedule: Schedule.spaced("25 millis") }),
  )

describe("PluginSupervisor reload", () => {
  ;(
    [
      { name: "on a helper-only save", helper: "nested/helper.ts", touchEntry: false },
      { name: "when the entrypoint also changes", helper: "nested/helper.ts", touchEntry: true },
      { name: "outside the configured plugin directory", helper: "../shared/helper.ts", touchEntry: false },
    ] as const
  ).forEach((scenario) => {
    it.live(`reloads helper-defined RPC methods ${scenario.name}`, () =>
      Effect.gen(function* () {
        const directory = yield* tmpdirScoped()
        const root = path.join(directory.path, "external/greeter")
        const file = path.join(root, "index.ts")
        const helper = path.join(root, scenario.helper)
        const entry = `export { default } from ${JSON.stringify("./" + scenario.helper)}`
        const source = (version: number) => `import { Schema } from ${JSON.stringify(import.meta.resolve("effect"))}
          export default {
            id: "greeter",
            async setup(ctx) {
              await ctx.rpc.register({ id: "greeter", methods: {
                status: { input: Schema.Unknown, output: Schema.Number },
                ${version > 1 ? "info: { input: Schema.Unknown, output: Schema.Number }," : ""}
              }, events: {} }, {
                status: async () => ${version},
                ${version > 1 ? `info: async () => ${version},` : ""}
              })
              await ctx.command.transform(editor => editor.add({ name: "greet-v${version}", execute: async () => {} }))
            }
          }`
        yield* Effect.promise(async () => {
          await Bun.write(file, entry)
          await Bun.write(helper, source(1))
          await Bun.write(path.join(directory.path, ".opencode/opencode.json"), JSON.stringify({ plugins: [root] }))
        })
        const watcher = yield* Watcher.Test
        const locations = yield* LocationServiceMap.Service
        yield* Effect.gen(function* () {
          const plugins = yield* Plugin.Service
          const rpc = yield* Rpc.Service
          const commands = yield* Command.Service
          yield* plugins.awaitActivation
          expect(yield* rpc.call("greeter", "status", {})).toBe(1)
          expect(yield* rpc.call("greeter", "info", {}).pipe(Effect.flip)).toMatchObject({
            type: "rpc.method_not_found",
          })

          yield* Effect.promise(async () => {
            await Bun.write(helper, source(2))
            if (scenario.touchEntry) {
              await Bun.write(file, entry + "; // updated entry")
              await fs.utimes(file, new Date(), new Date(Date.now() + 1000))
            }
          })
          yield* watcher.emit({ path: scenario.touchEntry ? file : helper, type: "update" })
          yield* rpc
            .call("greeter", "info", {})
            .pipe(Effect.retry({ times: 80, schedule: Schedule.spaced("25 millis") }))
          expect(yield* rpc.call("greeter", "info", {})).toBe(2)
          expect(yield* commands.get("greet-v1")).toBeUndefined()
          expect(yield* commands.get("greet-v2")).toBeDefined()

          // Failed helper evaluations retain the active registration and recover on the next save.
          yield* Effect.promise(() => Bun.write(helper, 'throw new Error("broken helper"); export default {}'))
          yield* watcher.emit({ path: helper, type: "update" })
          yield* failed(plugins)
          expect(yield* rpc.call("greeter", "info", {})).toBe(2)
          yield* Effect.promise(() => Bun.write(helper, source(3)))
          yield* watcher.emit({ path: helper, type: "update" })
          yield* commands.get("greet-v3").pipe(
            Effect.flatMap((command) => (command ? Effect.void : Effect.fail("activation pending"))),
            Effect.retry({ times: 80, schedule: Schedule.spaced("25 millis") }),
          )
          expect(yield* rpc.call("greeter", "info", {})).toBe(3)
          expect(yield* commands.get("greet-v2")).toBeUndefined()
        }).pipe(
          Effect.scoped,
          Effect.provide(locations.get(Location.Ref.make({ directory: AbsolutePath.make(directory.path) }))),
        )
      }),
    )
  })
  // The whole switch contract on the server: a turned-off plugin keeps its row, runs nothing, and a later config that
  // names it again runs it. The desktop writes `-<id>`, which is the path this proves.
  it.live("lists a turned-off configured plugin without running it, and runs it again", () =>
    Effect.gen(function* () {
      const directory = yield* tmpdirScoped()
      const root = path.join(directory.path, "external/greeter")
      const file = path.join(root, "index.ts")
      const config = path.join(directory.path, ".opencode/opencode.json")
      const write = (plugins: readonly string[]) => Effect.promise(() => Bun.write(config, JSON.stringify({ plugins })))
      yield* Effect.promise(() => Bun.write(file, greeter("greet-on")))
      yield* write([root])
      const watcher = yield* Watcher.Test
      const locations = yield* LocationServiceMap.Service
      yield* Effect.gen(function* () {
        const plugins = yield* Plugin.Service
        const commands = yield* Command.Service
        const states = () =>
          plugins
            .list()
            .pipe(Effect.map((list) => list.filter((plugin) => plugin.id === "greeter").map((plugin) => plugin.state)))
        yield* plugins.awaitActivation
        const rows = (yield* plugins.list()).filter((plugin) => plugin.id === "greeter")
        expect(rows.map((plugin) => plugin.state)).toEqual([{ status: "active" }])
        expect(rows.map((plugin) => plugin.source)).toEqual([{ type: "local", path: root }])

        yield* write(["-greeter"])
        yield* watcher.emit({ path: config, type: "update" })
        yield* settleEffect(states().pipe(Effect.map((values) => values[0]?.status === "disabled")))
        expect(yield* states()).toEqual([{ status: "disabled" }])
        expect(yield* commands.get("greet-on")).toBeUndefined()

        yield* write([root])
        yield* watcher.emit({ path: config, type: "update" })
        yield* settleEffect(states().pipe(Effect.map((values) => values[0]?.status === "active")))
        expect(yield* states()).toEqual([{ status: "active" }])
      }).pipe(
        Effect.scoped,
        Effect.provide(locations.get(Location.Ref.make({ directory: AbsolutePath.make(directory.path) }))),
      )
    }),
  )

  // A turned-off plugin whose code breaks afterwards keeps its row: the switch must still be able to turn it back on.
  it.live("keeps a turned-off plugin's row when its next activation cannot load it", () =>
    Effect.gen(function* () {
      const directory = yield* tmpdirScoped()
      const root = path.join(directory.path, "external/greeter")
      const file = path.join(root, "index.ts")
      const config = path.join(directory.path, ".opencode/opencode.json")
      const write = (plugins: readonly string[]) => Effect.promise(() => Bun.write(config, JSON.stringify({ plugins })))
      yield* Effect.promise(() => Bun.write(file, greeter("greet-on")))
      yield* write([root])
      const watcher = yield* Watcher.Test
      const locations = yield* LocationServiceMap.Service
      yield* Effect.gen(function* () {
        const plugins = yield* Plugin.Service
        const states = () =>
          plugins
            .list()
            .pipe(Effect.map((list) => list.filter((plugin) => plugin.id === "greeter").map((plugin) => plugin.state)))
        yield* plugins.awaitActivation
        expect(yield* states()).toEqual([{ status: "active" }])

        yield* write(["-greeter"])
        yield* watcher.emit({ path: config, type: "update" })
        yield* settleEffect(states().pipe(Effect.map((values) => values[0]?.status === "disabled")))

        // Break the entrypoint after it is off; the next activation cannot load it, and the row must stay.
        yield* Effect.promise(() => Bun.write(file, 'throw new Error("broken"); export default {}'))
        yield* watcher.emit({ path: file, type: "update" })
        yield* Effect.promise(() => Bun.sleep(300))
        expect(yield* states()).toEqual([{ status: "disabled" }])
      }).pipe(
        Effect.scoped,
        Effect.provide(locations.get(Location.Ref.make({ directory: AbsolutePath.make(directory.path) }))),
      )
    }),
  )

  // A plugin the config stops naming at all leaves the list: no row, no dead switch.
  it.live("drops a turned-off plugin's row once the config stops naming it", () =>
    Effect.gen(function* () {
      const directory = yield* tmpdirScoped()
      const root = path.join(directory.path, "external/greeter")
      const file = path.join(root, "index.ts")
      const config = path.join(directory.path, ".opencode/opencode.json")
      const write = (plugins: readonly string[]) => Effect.promise(() => Bun.write(config, JSON.stringify({ plugins })))
      yield* Effect.promise(() => Bun.write(file, greeter("greet-on")))
      yield* write([root])
      const watcher = yield* Watcher.Test
      const locations = yield* LocationServiceMap.Service
      yield* Effect.gen(function* () {
        const plugins = yield* Plugin.Service
        const states = () =>
          plugins
            .list()
            .pipe(Effect.map((list) => list.filter((plugin) => plugin.id === "greeter").map((plugin) => plugin.state)))
        yield* plugins.awaitActivation

        yield* write(["-greeter"])
        yield* watcher.emit({ path: config, type: "update" })
        yield* settleEffect(states().pipe(Effect.map((values) => values[0]?.status === "disabled")))

        yield* write([])
        yield* watcher.emit({ path: config, type: "update" })
        yield* settleEffect(states().pipe(Effect.map((values) => values.length === 0)))
        expect(yield* states()).toEqual([])
      }).pipe(
        Effect.scoped,
        Effect.provide(locations.get(Location.Ref.make({ directory: AbsolutePath.make(directory.path) }))),
      )
    }),
  )

  // Turning a plugin back on while its code is broken shows the failure alone: it is not off any more, so no disabled
  // row may survive to pull the switch back.
  it.live("turning a broken plugin back on shows only its failure, not a disabled row", () =>
    Effect.gen(function* () {
      const directory = yield* tmpdirScoped()
      const root = path.join(directory.path, "external/greeter")
      const file = path.join(root, "index.ts")
      const config = path.join(directory.path, ".opencode/opencode.json")
      const write = (plugins: readonly string[]) => Effect.promise(() => Bun.write(config, JSON.stringify({ plugins })))
      yield* Effect.promise(() => Bun.write(file, greeter("greet-on")))
      yield* write([root])
      const watcher = yield* Watcher.Test
      const locations = yield* LocationServiceMap.Service
      yield* Effect.gen(function* () {
        const plugins = yield* Plugin.Service
        const states = () =>
          plugins
            .list()
            .pipe(Effect.map((list) => list.filter((plugin) => plugin.id === "greeter").map((plugin) => plugin.state)))
        yield* plugins.awaitActivation
        yield* write(["-greeter"])
        yield* watcher.emit({ path: config, type: "update" })
        yield* settleEffect(states().pipe(Effect.map((values) => values[0]?.status === "disabled")))

        yield* Effect.promise(() => Bun.write(file, 'throw new Error("broken"); export default {}'))
        yield* write([root])
        yield* watcher.emit({ path: config, type: "update" })
        yield* settleEffect(
          plugins
            .list()
            .pipe(
              Effect.map((list) =>
                list.some((plugin) => plugin.state.status === "failed" && plugin.source.type === "local"),
              ),
            ),
        )

        expect(yield* states()).toEqual([])
      }).pipe(
        Effect.scoped,
        Effect.provide(locations.get(Location.Ref.make({ directory: AbsolutePath.make(directory.path) }))),
      )
    }),
  )

  ;(["discovered", "configured"] as const).forEach((mode) => {
    it.effect(`retains a ${mode} plugin change during initial activation`, () =>
      Effect.gen(function* () {
        const directory = yield* tmpdirScoped()
        const file = path.join(
          directory.path,
          mode === "discovered" ? ".opencode/plugins/greeter.ts" : "external/greeter/index.ts",
        )
        yield* Effect.promise(async () => {
          await Bun.write(file, greeter("greet-v1"))
          await fs.utimes(file, new Date(0), new Date(0))
          if (mode === "configured") {
            await Bun.write(
              path.join(directory.path, ".opencode/opencode.json"),
              JSON.stringify({ plugins: [path.dirname(file)] }),
            )
          }
        })
        const entered = yield* Deferred.make<void>()
        const gate = yield* Deferred.make<void>()
        const sdk = yield* SdkPlugins.Service
        yield* sdk.register(
          define({
            id: "gated",
            effect: () => Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(gate))),
          }),
        )
        const watcher = yield* Watcher.Test
        const locations = yield* LocationServiceMap.Service
        yield* Effect.gen(function* () {
          const plugins = yield* Plugin.Service
          const commands = yield* Command.Service
          yield* Deferred.await(entered)
          // The real ConfigPluginSource merges config-root changes and configured-path watches.
          // Emit while setup is blocked, without a bus event that could mask a lost source trigger.
          yield* Effect.promise(async () => {
            await Bun.write(file, greeter("greet-v2"))
            await fs.utimes(file, new Date(), new Date())
          })
          yield* watcher.emit({ path: file, type: "update" })
          const ready = yield* plugins.awaitActivation.pipe(Effect.forkScoped({ startImmediately: true }))
          yield* Deferred.succeed(gate, undefined)
          yield* advance(() => ready.pollUnsafe() !== undefined)
          yield* Fiber.join(ready)

          expect(yield* commands.get("greet-v1")).toBeUndefined()
          expect(yield* commands.get("greet-v2")).toBeDefined()
        }).pipe(
          Effect.scoped,
          Effect.provide(locations.get(Location.Ref.make({ directory: AbsolutePath.make(directory.path) }))),
        )
      }),
    )
  })

  it.live("keeps the running generation when an updated local plugin fails to import", () =>
    Effect.gen(function* () {
      const directory = yield* tmpdirScoped()
      const file = path.join(directory.path, ".opencode/plugins/greeter.ts")
      // Local plugin revisions key on mtime, so give each rewrite a distinct timestamp.
      const write = (content: string, mtime: Date) =>
        Effect.promise(async () => {
          await Bun.write(file, content)
          await fs.utimes(file, mtime, mtime)
        })
      yield* write(greeter("greet-v1"), new Date(Date.now() - 60_000))
      const bus = yield* Bus.Service
      const locations = yield* LocationServiceMap.Service
      yield* Effect.gen(function* () {
        const plugins = yield* Plugin.Service
        const commands = yield* Command.Service
        yield* plugins.awaitActivation
        expect(yield* commands.get("greet-v1")).toBeDefined()

        yield* write("export default {", new Date())
        yield* bus.publish(Event.Updated, {})
        const failure = yield* failed(plugins)

        expect(failure).toMatchObject({ source: { type: "local", path: file }, state: { status: "failed" } })
        // The broken revision never produced a generation, so the previous one keeps running.
        expect(yield* commands.get("greet-v1")).toBeDefined()
        expect(yield* plugins.list()).toContainEqual(
          expect.objectContaining({
            id: "greeter",
            source: { type: "local", path: file },
            state: { status: "active" },
          }),
        )
      }).pipe(
        Effect.scoped,
        Effect.provide(locations.get(Location.Ref.make({ directory: AbsolutePath.make(directory.path) }))),
      )
    }),
  )

  it.effect("serializes the periodic refresh behind an in-flight reload", () =>
    Effect.gen(function* () {
      const directory = yield* tmpdirScoped()
      npm.directory = path.join(directory.path, "fixture-pkg")
      npm.gate = undefined
      npm.peak = 0
      yield* Effect.promise(() =>
        Bun.write(
          path.join(npm.directory, "package.json"),
          JSON.stringify({ name: "fixture-pkg", exports: { "./server": "./server.ts" } }),
        ),
      )
      yield* Effect.promise(() => Bun.write(path.join(npm.directory, "server.ts"), greeter("greet-pkg")))
      yield* Effect.promise(() =>
        Bun.write(path.join(directory.path, ".opencode/opencode.json"), JSON.stringify({ plugins: ["fixture-pkg"] })),
      )
      const bus = yield* Bus.Service
      const locations = yield* LocationServiceMap.Service
      yield* Effect.gen(function* () {
        const plugins = yield* Plugin.Service
        const commands = yield* Command.Service
        // Real file imports can enqueue another debounce after the first virtual clock tick.
        const activated = Effect.gen(function* () {
          const ready = yield* plugins.awaitActivation.pipe(Effect.forkScoped({ startImmediately: true }))
          yield* advance(() => ready.pollUnsafe() !== undefined)
          yield* Fiber.join(ready)
        })
        yield* TestClock.adjust("100 millis")
        yield* activated
        expect(yield* commands.get("greet-pkg")).toBeDefined()
        expect(npm.peak).toBe(1)

        // Hold the next resolve open, then let the 24 hour refresh fire while it is blocked.
        const gate = yield* Deferred.make<void>()
        npm.gate = gate
        npm.inflight = 0
        npm.peak = 0
        yield* bus.publish(Event.Updated, {})
        yield* TestClock.adjust("100 millis")
        yield* advance(() => npm.inflight === 1)
        yield* TestClock.adjust("24 hours")
        // Without serialization the refresh resolves concurrently with the held reload and the peak reaches 2.
        yield* settle(() => npm.peak > 1, 50).pipe(Effect.ignore)
        const peak = npm.peak
        yield* Deferred.succeed(gate, undefined)
        npm.gate = undefined
        yield* TestClock.adjust("100 millis")
        yield* activated

        expect(peak).toBe(1)
      }).pipe(
        Effect.scoped,
        Effect.provide(locations.get(Location.Ref.make({ directory: AbsolutePath.make(directory.path) }))),
      )
    }),
  )
})

it.live("applies organization integration changes to running external plugins", () =>
  Effect.gen(function* () {
    const directory = yield* tmpdirScoped()
    const root = path.join(directory.path, "external/policy-fixture")
    const entered = path.join(directory.path, "entered")
    const configuration = path.join(directory.path, ".opencode/opencode.json")
    yield* Effect.promise(async () => {
      await Bun.write(
        path.join(root, "index.ts"),
        `await Bun.write(${JSON.stringify(entered)}, "loaded"); ${greeter("policy-greet")}`,
      )
      await Bun.write(
        configuration,
        JSON.stringify({
          plugins: [root],
          experimental: { policies: [{ action: "plugin.use", resource: "*", effect: "deny" }] },
        }),
      )
    })
    const watcher = yield* Watcher.Test
    const locations = yield* LocationServiceMap.Service
    yield* Effect.gen(function* () {
      const plugins = yield* Plugin.Service
      const commands = yield* Command.Service
      const config = yield* Config.Service
      yield* plugins.awaitActivation
      expect(yield* commands.get("policy-greet")).toBeUndefined()
      expect(yield* Effect.promise(() => Bun.file(entered).exists())).toBe(false)
      yield* Effect.promise(() => Bun.write(configuration, JSON.stringify({ plugins: [root] })))
      yield* watcher.emit({ path: configuration, type: "update" })
      yield* commands.get("policy-greet").pipe(
        Effect.flatMap((command) => (command ? Effect.void : Effect.fail("pending"))),
        Effect.retry({ times: 200, schedule: Schedule.spaced("10 millis") }),
      )
      expect(yield* Effect.promise(() => Bun.file(entered).exists())).toBe(true)
      yield* config.integration?.(
        Integration.ID.make("opencode"),
        organizationPolicy([{ action: "plugin.use", resource: root, effect: "deny" }]),
      ) ?? Effect.void
      yield* commands.get("policy-greet").pipe(
        Effect.flatMap((command) => (command ? Effect.fail("pending") : Effect.void)),
        Effect.retry({ times: 200, schedule: Schedule.spaced("10 millis") }),
      )
      yield* plugins.awaitActivation
      expect((yield* plugins.list()).some((plugin) => plugin.id === "greeter")).toBe(false)
      yield* config.integration?.(Integration.ID.make("opencode"), undefined) ?? Effect.void
      yield* commands.get("policy-greet").pipe(
        Effect.flatMap((command) => (command ? Effect.void : Effect.fail("pending"))),
        Effect.retry({ times: 200, schedule: Schedule.spaced("10 millis") }),
      )
    }).pipe(
      Effect.scoped,
      Effect.provide(locations.get(Location.Ref.make({ directory: AbsolutePath.make(directory.path) }))),
    )
  }),
)
