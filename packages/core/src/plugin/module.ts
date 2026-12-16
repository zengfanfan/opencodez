export * as PluginModule from "./module.js"

import type { Plugin } from "@opencode/plugin/effect/plugin"
import { Host } from "@opencode/plugin/host"
import { GuiBundle, type Features, type Source } from "@opencode/schema/plugin"
import { createPluginSources } from "@opencode/plugin/source"
import { Hash } from "@opencode/util/hash"
import { Npm } from "@opencode/util/npm"
import { Deferred, Effect, FiberSet, PubSub, Schema, Stream } from "effect"
import path from "path"
import { readFile, realpath, stat } from "node:fs/promises"
import { fileURLToPath, pathToFileURL } from "url"
import { containsDirectory } from "@opencode/util/path"
import type { ConfigPluginSource } from "../config/plugin/source.js"
import type { Generation } from "../plugin.js"
import { PluginPromise } from "./promise.js"
import { Config } from "../config.js"
import { ManagedPolicy } from "../managed-policy.js"
import { Watcher } from "../filesystem/watcher.js"

export interface Identity {
  readonly id?: string
  readonly features: Features
}

interface LoadOptions {
  readonly install?: boolean
  readonly previous?: {
    readonly id: string
    readonly identityRevision?: string
    readonly identityEntrypoint?: string
  }
  readonly allows?: (identity: Identity) => boolean
}

export const make = Effect.fn("PluginModule.make")(function* () {
  const config = yield* Config.Service
  const watcher = yield* Watcher.Service
  const scope = yield* Effect.scope
  const runPromise = yield* FiberSet.makeRuntimePromise()
  const changes = yield* PubSub.unbounded<void>()
  const watched = new Set<string>()
  const watch = Effect.fn("PluginModule.watch")(function* (file: string) {
    if (watched.has(file)) return
    watched.add(file)
    const ready = yield* Deferred.make<void>()
    const target = yield* Effect.promise(() => watchTarget(file))
    const updates = yield* watcher.subscribe(target, Deferred.succeed(ready, undefined))
    yield* updates.pipe(
      Stream.runForEach(() => PubSub.publish(changes, undefined)),
      Effect.ensuring(Deferred.succeed(ready, undefined)),
      Effect.forkIn(scope, { startImmediately: true }),
    )
    yield* Deferred.await(ready)
  })
  const sources = yield* Effect.acquireRelease(
    Effect.sync(() => createPluginSources((file) => runPromise(watch(file)))),
    (sources) => Effect.sync(() => sources.dispose()),
  )
  return {
    load: (operation: Extract<ConfigPluginSource.Operation, { type: "add" }>, options?: LoadOptions) =>
      Effect.gen(function* () {
        const version = operation.target.lastIndexOf("@")
        const target =
          path.isAbsolute(operation.target) || version <= 0 ? operation.target : operation.target.slice(0, version)
        if (ManagedPolicy.decision(ManagedPolicy.statements(yield* config.entries()), "plugin.use", target) === "deny")
          return { blocked: true as const }
        return yield* load(operation, sources, watch, options)
      }),
    pluginRevision: config.pluginRevision,
    changes: () => Stream.fromPubSub(changes),
  }
})

// A local plugin's directory (or legacy standalone file), where clients resolve its other parts.
export function source(target: string, version?: string): Extract<Source, { type: "local" } | { type: "package" }> {
  if (path.isAbsolute(target)) return { type: "local", path: target }
  return { type: "package", target, ...(version ? { version } : {}) }
}

// A missing dependency may have missing parents too. Watch the nearest existing
// ancestor recursively so creating the rest of the path can trigger recovery.
function watchTarget(file: string): Promise<Watcher.WatchInput> {
  return stat(file).then(
    (info) => ({ path: file, type: info.isDirectory() ? "directory" : "file" }),
    (cause) => {
      if (path.dirname(file) === file) throw cause
      return watchTarget(path.dirname(file))
    },
  )
}

const GuiOptions = GuiBundle.fields.options

const Module = Schema.Struct({
  default: Schema.Union([
    Schema.Struct({
      id: Schema.String,
      effect: Schema.declare<Plugin["effect"]>((input): input is Plugin["effect"] => typeof input === "function"),
    }),
    Schema.Struct({
      id: Schema.String,
      setup: Schema.declare<Parameters<typeof PluginPromise.fromPromise>[0]["setup"]>(
        (input): input is Parameters<typeof PluginPromise.fromPromise>[0]["setup"] => typeof input === "function",
      ),
    }),
  ]),
})

export class LoadError extends Schema.TaggedError<LoadError>()("PluginModule.LoadError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

const load = Effect.fn("PluginModule.load")(function* (
  operation: Extract<ConfigPluginSource.Operation, { type: "add" }>,
  sources: ReturnType<typeof createPluginSources>,
  watch: (file: string) => Effect.Effect<void>,
  options?: LoadOptions,
) {
  const local = path.isAbsolute(operation.target)
  const npm = yield* Npm.Service
  const installed = local
    ? undefined
    : options?.install === false
      ? yield* npm.resolve(operation.target)
      : yield* npm.add(operation.target)
  // Legacy auto-discovery still admits standalone server sources. Configured
  // local plugins always arrive here as directories.
  const entrypoints: Host.Entrypoints =
    local && (yield* Effect.promise(() => stat(operation.target))).isFile()
      ? { server: pathToFileURL(operation.target).href }
      : yield* Effect.sync(() => Host.resolve(installed ?? { directory: operation.target }))
  const entrypoint = entrypoints.server
  const directory = installed?.directory ?? operation.target
  const manifest = yield* Effect.sync(() => Host.projectPlugin(directory))
  const guiEntrypoint = entrypoints.projectGui ?? entrypoints.gui
  const features = {
    ...(entrypoint ? { server: true as const } : {}),
    ...(entrypoints.tui ? { tui: true as const } : {}),
    ...(entrypoint && entrypoints.rpc ? { rpc: true as const } : {}),
    ...(guiEntrypoint ? { gui: true as const } : {}),
    ...(entrypoints.projectGui ? { projectGui: true as const } : {}),
  }
  // A TUI-only package is not the server's to list; the TUI loads it from its own config.
  const found = entrypoint || guiEntrypoint
  if (!local && options?.install === false && !found) return { pending: true as const }
  if (!found) return yield* new LoadError({ message: `Plugin entrypoint not found: ${operation.target}` })
  const staticID = manifest?.id ?? (!entrypoint ? Host.packageID(installed ?? { directory }) : undefined)
  // A source path alone cannot vouch for an old runtime ID once its code changes.
  const previous = options?.previous
  const sameEntrypoint = entrypoint !== undefined && previous?.identityEntrypoint === entrypoint
  const cached = sameEntrypoint && local && previous?.identityRevision ? sources.current(entrypoint) : undefined
  const current = sameEntrypoint ? (local ? cached?.version : installed?.revision) : undefined
  const cachedID =
    current !== undefined && current === previous?.identityRevision ? previous.id : undefined
  // Original desktop packages have no project manifest. Use their package name for
  // cold discovery only. The supervisor rechecks the exported ID before activation.
  const desktopID = !previous?.identityRevision && entrypoints.gui ? Host.packageID(installed ?? { directory }) : undefined
  const identity = { id: staticID ?? cachedID ?? desktopID, features }
  if (options?.allows && !options.allows(identity)) return { disabled: identity }
  if (entrypoints.projectGui) {
    const [root, view] = yield* Effect.promise(() =>
      Promise.all([realpath(directory), realpath(fileURLToPath(entrypoints.projectGui!))]),
    )
    if (!containsDirectory(root, view))
      return yield* new LoadError({ message: "A project GUI must be inside its plugin package" })
  }
  yield* Effect.log({ msg: "loading plugin", id: operation.target, entrypoint: found })
  // A package with only a GUI part (and maybe a TUI part) has nothing to run here: its id is its package name, and its
  // other parts load from this listing.
  const server = entrypoint
    ? yield* loadServer(() => {
        // If a remembered runtime ID allowed this candidate, use the exact cached
        // import it endorsed. Re-reading on a cache miss would evaluate new code.
        if (!staticID && cachedID && cached) return cached.loaded
        if (local) return sources.read(entrypoint)
        return Host.load(entrypoint).then((module) => ({ module, version: installed?.revision }))
      })
    : undefined
  const plugin = server?.plugin ?? {
    id: staticID!,
    effect: () => Effect.void,
  }
  if (manifest && manifest.id !== plugin.id)
    return yield* new LoadError({ message: "Plugin ID differs from the static project manifest" })
  const revision = JSON.stringify([operation, server ? server.version : installed?.revision])
  // A local plugin's `./gui-experimental` bundle is outside the server entry's import graph: watch it, and let its
  // content change the GUI's revision, so an edit reloads the GUI like a server or TUI edit reloads theirs. A package's
  // bundle changes only with its installed version. The GUI's revision is a hash: windows receive it, and the operation
  // holds the options.
  const gui = local && guiEntrypoint ? fileURLToPath(guiEntrypoint) : undefined
  if (gui) yield* watch(gui)
  const bundle = gui ? Hash.sha256(yield* Effect.promise(() => readFile(gui))) : undefined
  // The GUI receives the same options as the server entry; they cross to the app, so they must be JSON.
  const guiOptions = guiEntrypoint
    ? yield* Schema.decodeUnknownEffect(GuiOptions)(operation.options).pipe(
        Effect.mapError((cause) => new LoadError({ message: "Plugin desktop options must be JSON", cause })),
      )
    : {}
  return {
    id: plugin.id,
    features,
    gui: guiEntrypoint
      ? {
          file: guiEntrypoint,
          revision: Hash.sha256(JSON.stringify([revision, bundle])),
          options: guiOptions,
          ...(entrypoints.projectGui ? { format: "project-view" as const } : {}),
        }
      : undefined,
    revision,
    identityRevision: server?.version,
    identityEntrypoint: entrypoint,
    source: source(operation.target, installed?.version),
    effect: (host) => plugin.effect({ ...host, options: operation.options }),
  } satisfies Generation
})

const loadServer = Effect.fn("PluginModule.loadServer")(function* (
  load: () => Promise<{ readonly module: unknown; readonly version?: string }>,
) {
  const loaded = yield* Effect.promise(load)
  const value = (yield* Schema.decodeUnknownEffect(Module)(loaded.module).pipe(
    Effect.mapError(
      (cause) =>
        new LoadError({
          message: "Plugin must export a default definition with an id and an effect or setup function.",
          cause,
        }),
    ),
  )).default
  return { plugin: "effect" in value ? value : PluginPromise.fromPromise(value), version: loaded.version }
})
