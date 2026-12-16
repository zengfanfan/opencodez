export * as PluginSupervisor from "./supervisor.js"

import { Event } from "@opencode/schema/config"
import { Cause, Effect, Layer, Queue, Stream } from "effect"
import { ConfigPluginSource } from "../config/plugin/source.js"
import { makeLocationNode } from "@opencode/util/effect/app-node"
import { Bus } from "../bus.js"
import { Npm } from "@opencode/util/npm"
import { Plugin } from "../plugin.js"
import { InstancePlugins } from "./instance.js"
import { PluginEnablement } from "./enablement.js"
import { PluginInternal } from "./internal.js"
import { PluginModule } from "./module.js"
import { SdkPlugins } from "./sdk.js"
import { PluginUpdate } from "./update.js"
import { Watcher } from "../filesystem/watcher.js"

type ConfiguredSource = Extract<Plugin.Source, { type: "package" } | { type: "local" }>
type Features = Plugin.Info["features"]

type DisabledRow = {
  readonly id: string
  readonly source: ConfiguredSource
  readonly features: Features
  readonly identified?: true
  readonly identityRevision?: string
  readonly identityEntrypoint?: string
}

const resolve = Effect.fn("PluginSupervisor.resolve")(function* (
  modules: Effect.Success<ReturnType<typeof PluginModule.make>>,
  pre: readonly Plugin.Generation[],
  post: readonly Plugin.Generation[],
  operations: readonly ConfigPluginSource.Operation[],
  install: boolean,
  running: ReadonlyMap<string, Plugin.Generation>,
  known: ReadonlyMap<string, DisabledRow>,
  obsolete: () => boolean,
) {
  const definitions = [...pre, ...post]
  const internalIDs = new Set(definitions.map((plugin) => plugin.id))
  const enabled = new Set(internalIDs)
  const packages = new Map<string, Plugin.Generation>()
  const ranks = new Map<string, number>()
  const pending = new Set<string>()
  const failures = new Map<string, Plugin.Failure>()
  const disabled = new Map<string, DisabledRow>()
  const rules = (candidate: PluginEnablement.Candidate) => PluginEnablement.rules(operations, candidate)
  const uncertain = PluginEnablement.restrictsUnknown(operations, internalIDs)
  const rememberDisabled = (
    id: string,
    source: ConfiguredSource,
    features: Features,
    identified = false,
    identity?: { readonly identityRevision?: string; readonly identityEntrypoint?: string },
  ) => {
    if (internalIDs.has(id)) return
    const prior = disabled.get(id) ?? known.get(id)
    // Prefer metadata from an actual declaration, including a bundle format found before evaluation.
    disabled.set(id, {
      id,
      source,
      features: { ...prior?.features, ...features },
      ...(identified || prior?.identified ? { identified: true } : {}),
      identityRevision: identity?.identityRevision,
      identityEntrypoint: identity?.identityEntrypoint,
    })
  }
  const previousFor = (target: string) =>
    running.get(target) ??
    Array.from(known.values()).find((row) => {
      const source = PluginEnablement.source(row.source)
      return row.identified && source !== undefined && PluginEnablement.sameSource(source, target)
    })

  for (const operation of operations) {
    if (operation.type !== "add") {
      const matching = (id: string) =>
        !PluginInternal.guarded.has(id) && PluginEnablement.selector(operation.target, id)
      if (operation.type === "remove")
        internalIDs.forEach((id) => {
          if (matching(id)) enabled.delete(id)
        })
      if (PluginEnablement.wildcard(operation.target) || internalIDs.has(operation.target)) continue
      // A cold start still has a row for a switch even if no bundle can be inspected.
      const hint =
        disabled.get(operation.target) ??
        known.get(operation.target) ??
        Array.from(running.values()).find((plugin) => plugin.id === operation.target)
      const identified = hint !== undefined && ("effect" in hint || hint.identified === true)
      const target = operation.type === "toggle" ? operation.source : undefined
      const remembered = PluginEnablement.source(hint?.source)
      const source = identified ? remembered : (target ?? remembered)
      if (!PluginEnablement.allows(rules({ id: operation.target, source })))
        rememberDisabled(
          operation.target,
          PluginModule.source(source ?? operation.target),
          hint?.features ?? {},
          identified,
          hint,
        )
      continue
    }

    const matching = Array.from(internalIDs).filter((id) => PluginEnablement.selector(operation.target, id))
    // Existing selectors can turn built-in/SDK plugins back on within their ordered list.
    if (matching.length || PluginEnablement.wildcard(operation.target) || operation.target.startsWith("opencode.")) {
      matching.forEach((id) => enabled.add(id))
      continue
    }
    if (
      Array.from(packages.values()).some((plugin) => operation.target === plugin.id) &&
      !packages.has(operation.target)
    )
      continue

    const previous = previousFor(operation.target)
    const identity = previous?.id
    const source = PluginModule.source(operation.target)
    const bound = operations.findLast(
      (rule) =>
        rule.type === "toggle" &&
        rule.source !== undefined &&
        PluginEnablement.sameSource(rule.source, operation.target),
    )
    const before = { id: identity ?? bound?.target, source: operation.target }
    if (!PluginEnablement.allows(rules(before))) {
      const id = before.id ?? operation.target
      if (
        before.id ||
        !operations.some(
          (rule) =>
            rule.type === "remove" &&
            PluginEnablement.wildcard(rule.target) &&
            PluginEnablement.selector(rule.target, operation.target),
        )
      )
        rememberDisabled(
          id,
          source,
          previous?.features ?? {},
          identity !== undefined || bound !== undefined,
          previous,
        )
      continue
    }

    let inspectedID: string | undefined
    const plugin = yield* modules
      .load(operation, {
        install,
        previous: uncertain ? previous : undefined,
        allows: (candidate) => {
          if (obsolete()) return false
          inspectedID = candidate.id
          if (candidate.id === undefined && uncertain) return false
          return PluginEnablement.allows(rules({ id: candidate.id, source: operation.target }))
        },
      })
      .pipe(
        Effect.catchCause((cause) => {
          const ref = `err_${crypto.randomUUID().slice(0, 8)}`
          const error = Cause.squash(cause)
          return Effect.logWarning("failed to load plugin", { target: operation.target, ref, cause }).pipe(
            Effect.as({
              error: error instanceof PluginModule.LoadError ? error.message : "Plugin failed to load",
              ref,
            }),
          )
        }),
      )
    if ("blocked" in plugin) {
      packages.delete(operation.target)
      failures.delete(operation.target)
      continue
    }
    if ("pending" in plugin) {
      pending.add(operation.target)
      continue
    }
    if ("disabled" in plugin && plugin.disabled) {
      const id = plugin.disabled.id
      if (id) rememberDisabled(id, source, plugin.disabled.features, true, previous)
      else
        failures.set(operation.target, {
          source,
          state: { status: "failed", error: "Plugin needs a static ID to apply a configured disable before loading" },
          features: plugin.disabled.features,
        })
      continue
    }
    if ("error" in plugin) {
      failures.set(operation.target, {
        source,
        state: { status: "failed", error: plugin.error, ref: plugin.ref },
        features: { server: true },
        ...(inspectedID
          ? {
              id: Plugin.ID.make(inspectedID),
              enablement: rules({ id: inspectedID, source: operation.target }),
            }
          : {}),
      })
      // The new revision never became a generation, so the one already running keeps its place.
      const retained = packages.get(operation.target) ?? running.get(operation.target)
      if (retained) packages.set(operation.target, retained)
      ranks.set(operation.target, PluginEnablement.rank(operation.scope))
      continue
    }
    if (plugin.id === undefined) continue
    const enablement = rules({ id: plugin.id, source: operation.target })
    if (!PluginEnablement.allows(enablement)) {
      rememberDisabled(plugin.id, source, plugin.features ?? {}, true, plugin)
      continue
    }
    failures.delete(operation.target)
    packages.set(operation.target, { ...plugin, enablement })
    ranks.set(operation.target, PluginEnablement.rank(operation.scope))
  }

  // Different projects can declare their own source or options under a shared plugin ID.
  // In one scope, keep the existing duplicate-ID failure rather than hiding a conflicting declaration.
  const preferred = new Map<string, number>()
  for (const [target, plugin] of packages)
    preferred.set(plugin.id, Math.max(preferred.get(plugin.id) ?? 0, ranks.get(target) ?? 0))
  const selected = new Map(
    Array.from(packages).filter(([target, plugin]) => ranks.get(target) === preferred.get(plugin.id)),
  )
  const ordered = [
    ...pre.filter((plugin) => enabled.has(plugin.id)),
    ...selected.values(),
    ...post.filter((plugin) => enabled.has(plugin.id)),
  ]
  const duplicate = (plugin: Plugin.Generation, index: number) =>
    ordered.findIndex((other) => other.id === plugin.id) !== index
  const active = ordered.filter((plugin, index) => !duplicate(plugin, index))
  const activeIDs = new Set(active.map((plugin) => plugin.id))
  const rows = Array.from(disabled.values()).filter(
    (row) =>
      !activeIDs.has(row.id) &&
      !PluginEnablement.allows(rules({ id: row.id, source: PluginEnablement.source(row.source) })),
  )
  return {
    plugins: active,
    packages: selected,
    disabled: rows.map((row) => ({
      id: Plugin.ID.make(row.id),
      source: row.source,
      features: row.features,
      enablement: rules({ id: row.id, source: PluginEnablement.source(row.source) }),
      state: { status: "disabled" as const },
    })),
    failures: [
      ...failures.values(),
      ...ordered.filter(duplicate).map((plugin) => ({
        id: Plugin.ID.make(plugin.id),
        source: plugin.source ?? { type: "builtin" as const },
        state: { status: "failed" as const, error: `Duplicate plugin ID: ${plugin.id}` },
        features: plugin.features ?? { server: true as const },
        ...(plugin.enablement ? { enablement: plugin.enablement } : {}),
      })),
    ],
    pending: [...pending],
    rows: rows.map((row) => [row.id, row] as const),
  }
})

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const registry = yield* Plugin.Service
    const sdk = yield* SdkPlugins.Service
    const instance = yield* InstancePlugins.Service
    const sources = yield* ConfigPluginSource.Service
    const modules = yield* PluginModule.make()
    const bus = yield* Bus.Service
    const updates = yield* PluginUpdate.Service
    const internal = yield* PluginInternal.list()
    let release: Effect.Effect<void> | undefined = yield* registry.hold()
    yield* Effect.addFinalizer(() => release ?? Effect.void)
    // Built-ins capture services from this layer; unload them before those services close.
    yield* Effect.addFinalizer(registry.close)
    let packages = new Set<string>()
    // Last generation handed to the registry per target; a failed reload keeps it in place.
    let running = new Map<string, Plugin.Generation>()
    // Turned-off rows by id, kept across resolves so one survives an activation that does not load it. A row, not a
    // generation: nothing of a turned-off plugin runs, so it needs no effect.
    let known = new Map<string, DisabledRow>()
    let outdated = new Set<string>()
    const updating = new Set<string>()
    let generation = 0
    let observed = 0

    const activate = Effect.fn("PluginSupervisor.activate")(function* () {
      const current = ++generation
      const requested = modules.pluginRevision?.()
      const obsolete = () => modules.pluginRevision?.() !== requested
      // Combine internal plugins with host-contributed plugins in boot order.
      // Instance-bound plugins come last: later activation can override earlier
      // container writes, so the instance's explicit choices win over globals.
      const pre = [...internal.pre, ...sdk.all(), ...instance.all()]
      const post = internal.post
      const operations = yield* sources.operations()
      // Activate everything available locally before waiting on missing package installs.
      const immediate = yield* resolve(modules, pre, post, operations, false, running, known, obsolete)
      if (obsolete()) return
      const source = (source: Plugin.Source) =>
        source.type === "package"
          ? {
              ...source,
              ...(outdated.has(source.target) ? { outdated: true as const } : {}),
              ...(updating.has(source.target) ? { updating: true as const } : {}),
            }
          : source
      const apply = (resolved: typeof immediate) =>
        registry.activate(
          resolved.plugins.map((plugin) => (plugin.source ? { ...plugin, source: source(plugin.source) } : plugin)),
          resolved.failures.map((failure) => ({ ...failure, source: source(failure.source) })),
          resolved.disabled.map((plugin) => ({ ...plugin, source: source(plugin.source) })),
        )
      yield* apply(immediate)
      const resolved = immediate.pending.length
        ? yield* resolve(modules, pre, post, operations, true, running, known, obsolete)
        : immediate
      if (obsolete()) return
      if (resolved !== immediate) yield* apply(resolved)
      running = resolved.packages
      // Only the rows this resolve turned off survive, so a plugin the config stops naming leaves the list for good.
      known = new Map(resolved.rows)
      const targets = new Set(
        [...resolved.plugins, ...resolved.failures].flatMap((plugin) =>
          plugin.source?.type === "package" ? [plugin.source.target] : [],
        ),
      )
      packages = targets
      yield* Effect.forEach(
        targets,
        (target) => updates.check(target).pipe(Effect.map((available) => [target, available] as const)),
        { concurrency: "unbounded" },
      ).pipe(
        Effect.flatMap((checked) => {
          if (current !== generation || obsolete()) return Effect.void
          const next = new Set(checked.flatMap(([target, available]) => (available ? [target] : [])))
          if (next.size === outdated.size && [...next].every((target) => outdated.has(target))) return Effect.void
          outdated = next
          return apply(resolved)
        }),
        Effect.forkScoped({ startImmediately: true }),
      )
    })
    // Start source consumers before activation, without an extra merge/debounce boundary delaying them.
    // Each source owns its upstream subscriptions; the queue retains the latest observed request.
    const triggers = yield* Queue.sliding<number>(1)
    // Make accepted work visible to awaitActivation before coalescing the burst.
    const notify = Effect.gen(function* () {
      observed++
      if (!release) release = yield* registry.hold()
      yield* Queue.offer(triggers, observed)
    })
    const watch = <A>(stream: Stream.Stream<A>) =>
      stream.pipe(
        Stream.runForEach(() => notify),
        Effect.forkScoped({ startImmediately: true }),
      )
    yield* watch(sources.changes())
    yield* watch(modules.changes())
    yield* watch(Stream.fromEffectRepeat(Effect.sleep("24 hours")))
    yield* watch(bus.subscribe([Event.Updated, SdkPlugins.Updated]))
    yield* watch(
      updates.changes().pipe(
        Stream.filter((update) => packages.has(update.target)),
        Stream.tap((update) =>
          Effect.sync(() => {
            update.outdated ? outdated.add(update.target) : outdated.delete(update.target)
            update.updating ? updating.add(update.target) : updating.delete(update.target)
          }),
        ),
      ),
    )
    // Run initial activation immediately; debounce only later requests. One consumer serializes both.
    yield* Stream.concat(Stream.succeed(0), Stream.fromQueue(triggers).pipe(Stream.debounce("100 millis"))).pipe(
      Stream.runForEach((target) =>
        Effect.gen(function* () {
          yield* activate().pipe(Effect.catchCause((cause) => Effect.logError("failed to reload plugins", { cause })))
          if (observed !== target) return
          const settled = release
          release = undefined
          if (settled) yield* settled
        }),
      ),
      Effect.forkScoped({ startImmediately: true }),
    )
  }),
)

const nodeDeps = [
  Plugin.node,
  SdkPlugins.node,
  InstancePlugins.node,
  ConfigPluginSource.node,
  PluginUpdate.node,
  Bus.node,
  Npm.node,
  Watcher.node,
  PluginInternal.requirements,
] as const

export const node = makeLocationNode({ name: "plugin-supervisor", layer, deps: nodeDeps })
