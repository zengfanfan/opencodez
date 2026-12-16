export * as Config from "./config.js"

import { makeLocationNode } from "@opencode/util/effect/app-node"
import path from "path"
import { isDeepStrictEqual } from "node:util"
import { parse, type ParseError } from "jsonc-parser"
import { Context, Deferred, Effect, Exit, FiberMap, Layer, Option, PubSub, Ref, Schema, Semaphore, Stream } from "effect"
import { Directory, Document, Info, type Patch, type Entry, Event } from "@opencode/schema/config"
import { Credential } from "./credential.js"
import { Bus } from "./bus.js"
import { Watcher } from "./filesystem/watcher.js"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { sameDirectory } from "@opencode/util/path"
import { Location } from "./location.js"
import { AbsolutePath } from "./schema.js"
import { ConfigVariable } from "./config/variable.js"
import { ConfigNormalize } from "./config/normalize.js"
import { ConfigDiscovery } from "./config/discovery.js"
import { ConfigDraft } from "./config/draft.js"
import { ConfigWatch } from "./config/watch.js"
import { ConfigIntegration } from "./config/integration.js"
import { ConfigManaged } from "./config/managed.js"
import { ManagedPolicy } from "./managed-policy.js"
import { Connection } from "@opencode/schema/connection"
import { WellKnown } from "./wellknown.js"
import { AppProcess } from "@opencode/util/process"
import { ChildProcess } from "effect/process"

export function latest<K extends keyof Info>(entries: readonly Entry[], key: K): Info[K] | undefined {
  return entries.findLast((entry): entry is Document => entry.type === "document" && entry.info[key] !== undefined)
    ?.info[key]
}

export type PluginScope = "global" | "project" | "location" | "managed"

const PluginConfigSaved = Bus.ephemeral({
  type: "config.plugin.saved",
  schema: { file: Schema.String, project: Schema.optional(Schema.String) },
})

export interface Interface {
  /** Returns location config documents and discovery sources from lowest to highest priority. */
  readonly entries: () => Effect.Effect<Entry[]>
  /** Plugin configuration provenance, independent of the file's priority in entries(). */
  readonly pluginScope?: (entry: Entry) => PluginScope
  /** Changes only when plugin settings change, so a pending plugin load can discard its old decision. */
  readonly pluginRevision?: () => number
  /** Compatibility roots consumed by internal compatibility plugins. */
  readonly compatibility?: () => Effect.Effect<{
    readonly claude: readonly AbsolutePath[]
    readonly agents: readonly AbsolutePath[]
  }>
  /**
   * Streams raw filesystem updates under config roots. Config owns root
   * topology and watch reconciliation; domain owners filter this feed for the
   * source files they parse and rebuild their own state.
   */
  readonly changes: () => Stream.Stream<Watcher.Update>
  /** Updates supported global config fields while preserving unrelated JSONC content. */
  readonly update?: (patch: Patch) => Effect.Effect<void, FSUtil.Error>
  /**
   * Replaces, or clears with `undefined`, the document an integration connection contributes. It loads right after
   * managed policies: its settings layer below remote, user, and project config, while its policies outrank theirs.
   * Changing it reloads config like any other source.
   */
  readonly integration?: (
    integrationID: ConfigIntegration.Document["integrationID"],
    document: ConfigIntegration.Document | undefined,
  ) => Effect.Effect<void>
}

export const Options = Schema.Struct({
  project: Schema.optional(Schema.Boolean),
  // false skips the system and global config dirs, ~/.claude, and ~/.agents;
  // wellknown, file, and content entries still load.
  global: Schema.optional(Schema.Boolean),
  system: Schema.optional(Schema.Union([Schema.Boolean, Schema.String])),
  // false skips ~/.claude and project .claude dirs.
  claude: Schema.optional(Schema.Boolean),
  file: Schema.optional(Schema.String),
  content: Schema.optional(Schema.String),
})
export type Options = typeof Options.Type

export class Service extends Context.Service<Service, Interface>()("@opencode/Config") {}

export interface TestInterface extends Interface {
  /** Replaces the entries returned by subsequent entries() calls. */
  readonly setEntries: (entries: Entry[]) => Effect.Effect<void>
  /** Emits one filesystem update to every changes() subscriber. */
  readonly emitChange: (update: Watcher.Update) => Effect.Effect<void>
}

export class Test extends Context.Service<Test, TestInterface>()("@opencode/Config/Test") {}

/** In-memory config for tests: static entries with replaceable state and a test-driven change feed. */
export const testLayer = (
  initial: Entry[] = [],
  compatibility: { readonly claude: readonly AbsolutePath[]; readonly agents: readonly AbsolutePath[] } = {
    claude: [],
    agents: [],
  },
) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const entries = yield* Ref.make(initial)
      const integrations = yield* Ref.make(new Map<string, ConfigIntegration.Document>())
      const updates = yield* PubSub.unbounded<Watcher.Update>()
      const service = Test.of({
        entries: () =>
          Effect.all([Ref.get(integrations), Ref.get(entries)]).pipe(
            Effect.map(([documents, entries]) => [...documents.values(), ...entries]),
          ),
        compatibility: () => Effect.succeed(compatibility),
        changes: () => Stream.fromPubSub(updates),
        setEntries: (next) => Ref.set(entries, next),
        emitChange: (update) => PubSub.publish(updates, update).pipe(Effect.asVoid),
        integration: (integrationID, document) =>
          Ref.update(integrations, (current) => {
            // Like config, keeps the document it holds when handed a deep-equal one.
            if (isDeepStrictEqual(current.get(integrationID), document)) return current
            const next = new Map(current)
            next.delete(integrationID)
            return document ? next.set(integrationID, document) : next
          }),
      })
      return Context.empty().pipe(Context.add(Service, service), Context.add(Test, service))
    }),
  )

export const layer = (options?: Options) =>
  Layer.effect(
    Service,
    Effect.gen(function* () {
      const fs = yield* FSUtil.Service
      const location = yield* Location.Service
      const watcher = yield* Watcher.Service
      const bus = yield* Bus.Service
      const credentials = yield* Credential.Service
      const globalService = yield* Global.Service
      const project = yield* fs.resolve(location.project.canonical)
      const projectConfig = path.join(project, ".opencode")
      const wellknown = yield* WellKnown.Service
      const processes = yield* AppProcess.Service
      const integrations = new Map<string, ConfigIntegration.Document>()
      // Integrations set their documents from outside this layer, so their reloads run with its services.
      const context = yield* Effect.context<FSUtil.Service | Global.Service | Location.Service>()
      const reloadLock = Semaphore.makeUnsafe(1)
      const decodeOptions = { errors: "all", onExcessProperty: "ignore" } as const
      const decodeInfo = Schema.decodeUnknownOption(Info, decodeOptions)
      const parseInfo = Effect.fn("Config.parseInfo")(function* (text: string, source: string) {
        const errors: ParseError[] = []
        const input: unknown = parse(text, errors, { allowTrailingComma: true })
        if (errors.length) {
          yield* Effect.logWarning("configuration normalization diagnostic", {
            source,
            path: "$",
            kind: "invalid",
            action: "rejected malformed JSON or JSONC document",
          })
          return
        }
        const result = ConfigNormalize.normalize(input)
        // Every reload repeats the routine notes on a config that loads. A rejected config or a dropped malformed
        // setting is the user's to fix, so those stay warnings.
        yield* Effect.forEach(result.diagnostics, (diagnostic) => {
          const log = result.type === "rejected" || diagnostic.kind === "invalid" ? Effect.logWarning : Effect.logDebug
          return log("configuration normalization diagnostic", {
            source,
            path: diagnostic.path[0] === "$" ? "$" : `$.${diagnostic.path.join(".")}`,
            kind: diagnostic.kind,
            action: diagnostic.message,
          })
        })
        if (result.type === "rejected") return
        const info = Option.getOrUndefined(decodeInfo(result.encoded))
        if (info) return info
        yield* Effect.logWarning("configuration normalization diagnostic", {
          source,
          path: "$",
          kind: "invalid",
          action: "rejected canonical configuration after final validation",
        })
      })

      const loadFile = Effect.fnUntraced(function* (
        filepath: string,
        files: Map<string, ConfigDraft.Loaded>,
        seen: Set<string>,
      ) {
        seen.add(filepath)
        const result = yield* fs.readFileStringResult(filepath)
        if (result.type === "missing") return
        // A file we cannot read tells us nothing, and writing over it could destroy what it holds.
        if (result.type !== "ok") {
          files.set(filepath, { unreadable: true })
          return
        }
        const raw = ConfigDraft.normalize(result.text)
        const substituted = yield* ConfigVariable.substitute({ type: "path", path: filepath, text: raw })
        const info = yield* parseInfo(substituted, filepath)
        const document = info ? new Document({ type: "document", path: AbsolutePath.make(filepath), info }) : undefined
        files.set(filepath, { raw, parsed: substituted, document })
        return document
      })

      const loadWellknownEntry = Effect.fnUntraced(function* (entry: WellKnown.Entry) {
        const auth = entry.manifest.auth
        const credential = (yield* credentials.list(entry.integrationID)).at(-1)
        const variables = auth && credential?.value.type === "key" ? { [auth.env]: credential.value.key } : undefined
        // Logging out drops the saved remote config, so the source supplies nothing until a fresh fetch succeeds.
        if (!variables) return yield* wellknown.clearCached(entry.origin).pipe(Effect.as([]))
        // A failed refresh keeps the last resolved config so remote providers and allowlists do not disappear.
        const configs = yield* wellknown.resolve(entry, variables).pipe(
          Effect.catch((error) =>
            Effect.logWarning("failed to load wellknown config", { source: entry.origin, error }).pipe(
              Effect.andThen(wellknown.cached(entry.origin)),
            ),
          ),
        )
        return yield* Effect.forEach(configs, (config) =>
          ConfigVariable.substitute({
            type: "virtual",
            source: entry.origin,
            dir: entry.origin,
            text: JSON.stringify(config),
            env: variables,
          }).pipe(
            Effect.flatMap((text) => parseInfo(text, entry.origin)),
            Effect.map((info) =>
              info
                ? new ConfigIntegration.WellKnownDocument({
                    type: "document",
                    info,
                    integrationID: entry.integrationID,
                  })
                : undefined,
            ),
          ),
        ).pipe(Effect.map((documents) => documents.filter((document) => document !== undefined)))
      })

      const loadWellknown = Effect.fn("Config.loadWellknown")(function* () {
        const entries = yield* wellknown
          .entries()
          .pipe(
            Effect.catch((error) =>
              Effect.logWarning("failed to discover wellknown config", { error }).pipe(Effect.as([] as const)),
            ),
          )
        return yield* Effect.forEach(entries, (entry) =>
          loadWellknownEntry(entry).pipe(
            Effect.map((documents) => ({ integrationID: entry.integrationID, documents })),
          ),
        )
      })

      // `integration.use` decides whether an integration may supply anything. Only managed policies can withhold the
      // documents an integration delivers, so a project file can never strip the Console document carrying org policy.
      // A withheld document keeps its policies, so denying an integration never lifts the restrictions it carries.
      const supplies = Effect.fnUntraced(function* (
        lockdown: ReturnType<typeof ManagedPolicy.statements>,
        integrationID: string,
        connection?: Connection.Info,
      ) {
        const stored =
          connection?.type === "credential" ? yield* credentials.get(Credential.ID.make(connection.id)) : undefined
        const resource = ManagedPolicy.integrationResource(
          integrationID,
          stored ? ManagedPolicy.account(stored.value) : undefined,
        )
        return ManagedPolicy.decision(lockdown, "integration.use", resource) !== "deny"
      })

      const loadPreferences = Effect.fn("Config.loadPreferences")(function* (plist: AbsolutePath) {
        const result = yield* processes
          .run(ChildProcess.make("plutil", ["-convert", "json", "-o", "-", plist], { stdin: "ignore" }), {
            timeout: "10 seconds",
          })
          .pipe(Effect.flatMap(AppProcess.requireSuccess), Effect.option)
        if (Option.isNone(result)) {
          yield* Effect.logWarning("failed to convert managed preferences", { source: plist })
          return []
        }
        const text = yield* ConfigVariable.substitute({
          type: "virtual",
          source: plist,
          dir: path.dirname(plist),
          text: ConfigDiscovery.stripPreferenceMetadata(result.value.stdout.toString()),
        })
        const info = yield* parseInfo(text, plist)
        return info ? [new Document({ type: "document", path: plist, info })] : []
      })

      const loadDirectory = Effect.fnUntraced(function* (
        directory: AbsolutePath,
        files: Map<string, ConfigDraft.Loaded>,
        seen: Set<string>,
      ) {
        return [
          ...(yield* Effect.forEach(ConfigDiscovery.names, (file) =>
            loadFile(path.join(directory, file), files, seen),
          ).pipe(Effect.map((configs) => configs.filter((config): config is Document => config !== undefined)))),
          new Directory({ type: "directory", path: directory }),
        ]
      })

      const load = Effect.fn("Config.load")(function* (sources: ConfigDiscovery.Sources) {
        const files = new Map<string, ConfigDraft.Loaded>()
        const seen = new Set<string>()
        const direct = yield* Effect.forEach(sources.direct, (filepath) => loadFile(filepath, files, seen)).pipe(
          Effect.orDie,
          Effect.map((entries) => entries.filter((entry): entry is Document => entry !== undefined)),
        )

        const explicit = sources.explicit
          ? yield* loadFile(sources.explicit, files, seen).pipe(
              Effect.map((config) => (config ? [config] : [])),
              Effect.orDie,
            )
          : []
        const content =
          options?.content !== undefined
            ? yield* ConfigVariable.substitute({
                type: "virtual",
                source: "OPENCODE_CONFIG_CONTENT",
                dir: location.directory,
                text: options.content,
              }).pipe(
                Effect.flatMap((text) => parseInfo(text, "OPENCODE_CONFIG_CONTENT")),
                Effect.map((info) => (info ? [new Document({ type: "document", info })] : [])),
                Effect.orDie,
              )
            : []

        // Managed settings load last so they override everything, and MDM
        // preferences outrank the system directory as in V1. Policies evaluate
        // in reverse load order, so managed policies split off and load first
        // to keep final file-based authority.
        const managed = [
          ...(sources.system?.present ? yield* loadDirectory(sources.system.path, files, seen).pipe(Effect.orDie) : []),
          ...(sources.preferences ? yield* loadPreferences(sources.preferences).pipe(Effect.orDie) : []),
        ]
        const managedPolicies = managed
          .flatMap((entry) =>
            entry.type === "document" && entry.info.policies
              ? [
                  new ConfigManaged.Document({
                    type: "document",
                    path: entry.path,
                    info: new Info({ policies: entry.info.policies }),
                  }),
                ]
              : [],
          )
          .toReversed()
        const managedSettings = managed.map((entry) =>
          entry.type === "document"
            ? new ConfigManaged.Document({ ...entry, info: new Info({ ...entry.info, policies: undefined }) })
            : entry,
        )
        // Integration documents load right after managed policies: every remote, user, and project layer overrides
        // their settings, and since policies evaluate earliest-loaded first, only managed policies outrank theirs.
        // Global entries sit below explicit and direct files; project directories rank above them.
        const globalSupplementary = sources.global
          ? yield* loadDirectory(sources.global, files, seen).pipe(Effect.orDie)
          : []
        const projectSupplementary = yield* Effect.forEach(
          // The draft has a stable insertion point even before Settings creates the first file.
          sources.project.filter((root) => root.present || sameDirectory(root.path, projectConfig)),
          (root) => loadDirectory(root.path, files, seen),
        ).pipe(
          Effect.orDie,
          Effect.map((entries) => entries.flat()),
        )
        const lockdown = ManagedPolicy.statements(managedPolicies)
        const integrated = yield* Effect.forEach(integrations.values(), (document) =>
          supplies(lockdown, document.integrationID, document.connection).pipe(
            Effect.map((allowed) =>
              allowed
                ? document
                : new ConfigIntegration.Document({ ...document, info: new Info({ policies: document.info.policies }) }),
            ),
          ),
        )
        const wellknownDocuments = yield* Effect.forEach(yield* loadWellknown().pipe(Effect.orDie), (entry) =>
          supplies(lockdown, entry.integrationID).pipe(
            Effect.map((allowed) =>
              allowed
                ? entry.documents
                : entry.documents.map(
                    (document) =>
                      new ConfigIntegration.WellKnownDocument({
                        ...document,
                        info: new Info({ policies: document.info.policies }),
                      }),
                  ),
            ),
          ),
        )
        return {
          entries: [
            ...managedPolicies,
            ...integrated,
            ...wellknownDocuments.flat(),
            ...globalSupplementary,
            ...explicit,
            ...direct,
            ...projectSupplementary,
            ...content,
            ...managedSettings,
          ],
          files,
          seen,
        }
      })

      const initial = yield* ConfigDiscovery.discover(options)
      let sources = initial
      const first = yield* load(initial)
      const directory = initial.global ?? AbsolutePath.make(globalService.config)
      const isProjectConfig = (file: string) =>
        ConfigDraft.isGlobalFile(file, project) || ConfigDraft.isGlobalFile(file, projectConfig)

      // Everything below is this process's view of the global files. A read is authoritative only until the process
      // writes; after that the memory value is, and the file follows asynchronously.
      const raw = new Map<string, string>()
      const parsed = new Map<string, string>()
      const present = new Set<string>()
      const unreadable = new Set<string>()
      const pending = new Map<string, ConfigDraft.Pending>()
      const generations = new Map<string, number>()
      const writes = new Map<string, Deferred.Deferred<void>>()
      const stateLock = Semaphore.makeUnsafe(1)
      /**
       * Bumped by every commit that changes what this process knows, so a load that started earlier can tell its disk
       * snapshot is stale and reschedule instead of writing old values back over a newer local one.
       */
      let stateVersion = 0

      /**
       * Adopts a load result as the new local view. Paths this process still owns keep their value: a read that raced a
       * write would otherwise put a partial file back in front of the user's change.
       */
      const remember = (input: { readonly files: Map<string, ConfigDraft.Loaded>; readonly seen: Set<string> }) => {
        for (const file of Array.from(raw.keys())) {
          if (!pending.has(file)) raw.delete(file)
        }
        for (const file of Array.from(parsed.keys())) {
          if (!pending.has(file)) parsed.delete(file)
        }
        for (const file of Array.from(present)) {
          if (!pending.has(file)) present.delete(file)
        }
        for (const file of Array.from(unreadable)) {
          if (!pending.has(file)) unreadable.delete(file)
        }
        for (const [file, loaded] of input.files) {
          if (pending.has(file)) continue
          if (loaded.raw !== undefined) raw.set(file, loaded.raw)
          if (loaded.parsed !== undefined) parsed.set(file, loaded.parsed)
          if (loaded.unreadable) unreadable.add(file)
        }
        for (const file of input.seen) {
          if (pending.has(file)) continue
          if (raw.has(file) || unreadable.has(file)) present.add(file)
        }
      }
      remember(first)
      let configs = first.entries
      let pluginRevision = 0
      const pluginDeclarations = (entries: readonly Entry[]) =>
        entries.flatMap((entry) => entry.type === "document" && entry.info.plugins ? [[entry.path, entry.info.plugins]] : [])

      const updates = yield* PubSub.unbounded<Watcher.Update>()
      const reloads = yield* PubSub.sliding<void>(1)
      // Readiness rescans recover writes made before a watch attached.
      const requestReload = PubSub.publish(reloads, undefined).pipe(Effect.asVoid)
      const watched = yield* FiberMap.make<string>()
      /**
       * Files the watcher reported since the last pass, plus whether an internal caller wants a plain rescan. Batching
       * keeps the existing debounce: one editor save is several events, and each must not cost a full discovery.
       */
      const changed = yield* Ref.make({ files: new Set<string>(), rescan: false })
      const reconcile = Effect.fn("Config.reconcileWatches")(function* (sources: ConfigDiscovery.Sources) {
        const plan = ConfigWatch.plan(sources)
        for (const key of Array.from(watched, ([key]) => key)) {
          if (!plan.has(key)) yield* FiberMap.remove(watched, key)
        }
        for (const [key, target] of plan) {
          yield* watcher
            .subscribe(target, requestReload)
            .pipe(
              Effect.flatMap(
                Stream.runForEach((update) =>
                  PubSub.publish(updates, update).pipe(
                    Effect.andThen(Ref.update(changed, (state) => ({ ...state, files: state.files.add(update.path) }))),
                    Effect.andThen(requestReload),
                  ),
                ),
              ),
              FiberMap.run(watched, key, { onlyIfMissing: true, startImmediately: true }),
            )
        }
      })

      /**
       * Writes the current local value of one path, retrying with backoff. Each attempt reads what to write under the
       * lock, so a value replaced mid-write is written once on the next pass instead of twice.
       */
      const flush = Effect.fn("Config.flush")(function* (file: string) {
        for (let attempt = 0; ; attempt++) {
          const job = yield* stateLock.withPermit(
            Effect.sync(() => {
              const current = pending.get(file)
              return current?.status === "writing" ? current : undefined
            }),
          )
          if (!job) return
          const write =
            isProjectConfig(file) && !ConfigDraft.isGlobalFile(file, directory)
              ? writeProjectFile(file, job.raw)
              : fs.writeWithDirs(file, job.raw)
          const written = yield* write.pipe(
            Effect.as(true),
            Effect.catch(() => Effect.succeed(false)),
          )
          const outcome = yield* stateLock.withPermit(
            Effect.sync(() => {
              const current = pending.get(file)
              if (written) {
                // The file now holds this value. If a newer one replaced it while the write ran, leave it pending so the
                // loop writes it too; only the bookkeeping for the value that landed is settled here.
                if (current?.generation === job.generation) {
                  pending.delete(file)
                  unreadable.delete(file)
                  stateVersion += 1
                }
                return pending.has(file) ? ("again" as const) : ("done" as const)
              }
              // A newer local value superseded this one, so its failure is not worth reporting or retrying.
              if (current?.generation !== job.generation) return "done" as const
              if (attempt < 2) return "retry" as const
              pending.set(file, { ...job, status: "failed" })
              stateVersion += 1
              return "failed" as const
            }),
          )
          if (written && job.pluginsChanged) {
            // Linked locations may have filesystem watching off. Adopt the successful write in
            // matching scopes even then, instead of notifying them while the old disk value is visible.
            yield* bus.publish(
              PluginConfigSaved,
              {
                file,
                ...(!ConfigDraft.isGlobalFile(file, directory) ? { project } : {}),
              },
              { global: true },
            )
          }
          if (outcome === "done") return
          if (outcome === "failed") return yield* report(file)
          if (outcome === "again") continue
          yield* Effect.sleep(`${[200, 1_000, 3_000][attempt] ?? 3_000} millis`)
        }
      })

      const writeProjectFile = Effect.fn("Config.writeProjectFile")(function* (file: string, text: string) {
        const temp = path.join(path.dirname(file), `.opencode-config-${crypto.randomUUID()}.tmp`)
        if (!(yield* safeProjectFile(file))) return yield* new FSUtil.FileSystemError({ method: "config.update" })
        yield* fs.makeDirectory(path.dirname(file), { recursive: true })
        const prior = yield* fs.stat(file).pipe(
          Effect.catchIf(
            (error) => error.reason._tag === "NotFound",
            () => Effect.undefined,
          ),
        )
        // A temporary draft must never expose a config that was private.
        yield* fs
          .writeFileString(temp, text, { mode: prior?.mode ?? 0o600, flag: "wx" })
          .pipe(
            Effect.andThen(fs.rename(temp, file)),
            Effect.ensuring(fs.remove(temp, { force: true }).pipe(Effect.ignore)),
          )
      })

      const safeProjectFile = Effect.fn("Config.safeProjectFile")(function* (file: string) {
        if (!(yield* fs.isDir(project))) return false
        const actualParent = yield* fs.resolve(path.dirname(file))
        const actualFile = yield* fs.resolve(file)
        // Reject config symlinks and directory junctions so a project write cannot target a different scope.
        return sameDirectory(actualParent, path.dirname(file)) && sameDirectory(actualFile, file)
      })

      const writer = Effect.fn("Config.writer")(function* (file: string) {
        while (true) {
          yield* flush(file).pipe(Effect.catchCause(() => Effect.void))
          const waiter = yield* stateLock.withPermit(
            Effect.sync(() => {
              const current = pending.get(file)
              if (current?.status === "writing") return { deferred: undefined }
              const existing = writes.get(file)
              if (existing) return { deferred: existing }
              const deferred = Deferred.makeUnsafe<void>()
              writes.set(file, deferred)
              return { deferred }
            }),
          )
          if (!waiter.deferred) continue
          yield* Deferred.await(waiter.deferred).pipe(Effect.catchCause(() => Effect.void))
        }
      })

      const workers = yield* FiberMap.make<string>()
      const wake = (file: string) =>
        stateLock.withPermit(
          Effect.sync(() => {
            const deferred = writes.get(file)
            writes.delete(file)
            if (deferred) Deferred.doneUnsafe(deferred, Exit.void)
          }),
        ).pipe(Effect.andThen(FiberMap.run(workers, file, writer(file), { onlyIfMissing: true, startImmediately: true })))

      /** Publishes the failure once, after the lock, so a listener calling back into config cannot deadlock it. */
      const report = (file: string) =>
        bus
          .publish(Event.PersistFailed, { path: file, message: "Could not save the configuration file" }, { global: true })
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logError("failed to publish config persistence failure", { path: file, cause }),
            ),
          )

      /**
       * Re-reads the files the watcher reported and returns whether anything this process does not own changed. Paths
       * it still owns are left alone: a read that raced a write would put a partial file back over the user's change.
       */
      const adopt = Effect.fn("Config.adopt")(function* (files: ReadonlySet<string>) {
        const expected = yield* stateLock.withPermit(Effect.sync(() => stateVersion))
        const results = new Map<string, FSUtil.ReadResult>()
        for (const file of files) {
          results.set(
            file,
            yield* fs
              .readFileStringResult(file)
              .pipe(
                Effect.catch((error): Effect.Effect<FSUtil.ReadResult> => Effect.succeed({ type: "error", error })),
              ),
          )
        }
        const outcome = yield* stateLock.withPermit(
          Effect.sync(() => {
            // A local write or another commit landed while the reads ran, so they describe a state that is already
            // gone. Rescheduling is cheaper than deciding which half of a mixed snapshot to trust.
            if (stateVersion !== expected) return "stale" as const
            let changed = false
            for (const [file, result] of results) {
              if (pending.has(file)) continue
              if (result.type === "missing") {
                if (!present.has(file)) continue
                raw.delete(file)
                parsed.delete(file)
                present.delete(file)
                unreadable.delete(file)
                changed = true
                continue
              }
              if (result.type !== "ok") {
                // A file that exists but cannot be read tells us nothing about its contents, so writing over it could
                // destroy what it holds.
                if (unreadable.has(file)) continue
                unreadable.add(file)
                present.add(file)
                changed = true
                continue
              }
              if (unreadable.delete(file)) changed = true
              if (ConfigDraft.normalize(result.text) !== raw.get(file)) changed = true
            }
            if (!changed) return "unchanged" as const
            configs = ConfigDraft.merge({
              entries: configs,
              previous: configs,
              pending,
              unreadable,
              directory,
              project,
            })
            stateVersion += 1
            return "adopted" as const
          }),
        )
        return outcome
      })

      const reload = Effect.fn("Config.reload")(
        function* () {
          const discovered = yield* ConfigDiscovery.discover(options)
          const expected = yield* stateLock.withPermit(Effect.sync(() => stateVersion))
          const next = yield* load(discovered)
          yield* reconcile(discovered)
          const committed = yield* stateLock.withPermit(
            Effect.sync(() => {
              // A local write or another commit landed while this load was running, so its disk contents are already
              // stale. Dropping it and scheduling another read is cheaper than deciding which half to keep.
              if (stateVersion !== expected) return false
              remember(next)
              const merged = ConfigDraft.merge({
                entries: next.entries,
                previous: configs,
                pending,
                unreadable,
                directory,
                project,
              })
              const compatibilityChanged =
                !isDeepStrictEqual(sources.claude, discovered.claude) ||
                !isDeepStrictEqual(sources.agents, discovered.agents)
              if (isDeepStrictEqual(configs, merged) && !compatibilityChanged) {
                sources = discovered
                return true
              }
              sources = discovered
              if (!isDeepStrictEqual(pluginDeclarations(configs), pluginDeclarations(merged))) pluginRevision++
              configs = merged
              stateVersion += 1
              return true
            }),
          )
          if (!committed) return yield* requestReload
          yield* bus.publish(Event.Updated, {})
        },
        (effect) => reloadLock.withPermit(effect),
      )

      /**
       * Handles one debounced batch of watcher events. Files this process does not own are read fresh first, so an
       * external edit is adopted before the reload rebuilds everything from the same disk state.
       */
      const refresh = Effect.fn("Config.refresh")(function* () {
        const batch = yield* Ref.getAndSet(changed, { files: new Set<string>(), rescan: false })
        if (batch.files.size) {
          const outcome = yield* adopt(batch.files)
          // Own values blocked every file, so there is nothing new to load.
          if (outcome === "unchanged") return
          if (outcome === "stale") return yield* Ref.update(changed, (state) => ({ ...state, files: new Set([...state.files, ...batch.files]) })).pipe(Effect.andThen(requestReload))
        }
        yield* reload()
      })

      // Subscribe eagerly so synchronous watch readiness isn't dropped.
      const pendingReloads = yield* PubSub.subscribe(reloads)
      yield* Stream.fromSubscription(pendingReloads).pipe(
        Stream.debounce("100 millis"),
        Stream.runForEach(() =>
          refresh().pipe(Effect.catchCause((cause) => Effect.logError("failed to reload config", { cause }))),
        ),
        Effect.forkScoped({ startImmediately: true }),
      )
      yield* bus.subscribe(PluginConfigSaved).pipe(
        Stream.filter(({ data }) =>
          data.project === undefined
            ? !!sources.global && ConfigDraft.isGlobalFile(data.file, sources.global)
            : sameDirectory(data.project, project) && isProjectConfig(data.file),
        ),
        Stream.runForEach(({ data }) =>
          Ref.update(changed, (state) => ({ ...state, files: state.files.add(data.file) })).pipe(
            Effect.andThen(requestReload),
          ),
        ),
        Effect.forkScoped({ startImmediately: true }),
      )
      yield* bus.subscribe(Credential.Event.Switched).pipe(
        Stream.filterEffect((event) =>
          wellknown.entries().pipe(
            Effect.map((entries) => entries.some((entry) => entry.integrationID === event.data.integrationID)),
            Effect.orElseSucceed(() => false),
          ),
        ),
        Stream.runForEach(() =>
          reload().pipe(Effect.catchCause((cause) => Effect.logError("failed to reload wellknown config", { cause }))),
        ),
        Effect.forkScoped({ startImmediately: true }),
      )
      yield* bus.subscribe(WellKnown.Event.Updated).pipe(
        Stream.runForEach(() =>
          reload().pipe(Effect.catchCause((cause) => Effect.logError("failed to reload wellknown sources", { cause }))),
        ),
        Effect.forkScoped({ startImmediately: true }),
      )
      yield* Effect.sleep("10 minutes").pipe(
        Effect.andThen(
          Effect.suspend(() => {
            if (!wellknown.snapshot().length) return Effect.void
            return Effect.gen(function* () {
              const changed = yield* wellknown
                .refresh()
                .pipe(
                  Effect.catch((error) =>
                    Effect.logWarning("failed to refresh wellknown manifests", { error }).pipe(Effect.as(false)),
                  ),
                )
              if (!changed) yield* reload()
            }).pipe(Effect.catchCause((cause) => Effect.logWarning("failed to refresh wellknown config", { cause })))
          }),
        ),
        Effect.forever,
        Effect.forkScoped({ startImmediately: true }),
      )
      yield* reloadLock.withPermit(reconcile(initial))

      /**
       * Applies a patch to the in-memory document and schedules the write. Nothing here reads or waits for the disk:
       * the returned value is already what every reader sees, and the file catches up on its own.
       */
      const update = Effect.fn("Config.update")(function* (input: Patch) {
        const requestedProject = input.plugin?.projectID
        if (
          requestedProject !== undefined &&
          (requestedProject !== location.project.id ||
            !sameDirectory(yield* fs.resolve(location.directory), project) ||
            !sources.project.some((root) => sameDirectory(root.path, projectConfig)) ||
            input.shell !== undefined ||
            input.models !== undefined)
        )
          return yield* new FSUtil.FileSystemError({ method: "config.update" })
        const file = yield* stateLock.withPermit(
          Effect.gen(function* () {
            const target = ConfigDraft.target({
              present,
              pending,
              directory,
              project: requestedProject === undefined ? undefined : project,
            })
            if (requestedProject !== undefined && !(yield* safeProjectFile(target)))
              return yield* new FSUtil.FileSystemError({ method: "config.update" })
            // Without the current contents there is nothing safe to patch: writing would replace everything the file
            // holds with just this change.
            if (unreadable.has(target) || (present.has(target) && !raw.has(target) && !pending.has(target)))
              return yield* new FSUtil.FileSystemError({ method: "config.update" })
            const current = pending.get(target)
            const baseRaw = current?.raw ?? raw.get(target) ?? "{}\n"
            const baseParsed = current?.parsed ?? parsed.get(target) ?? "{}\n"
            const [nextRaw, nextParsed] = yield* Effect.try({
              try: () =>
                [
                  ConfigDraft.normalize(ConfigDraft.patch(baseRaw, input)),
                  ConfigDraft.normalize(ConfigDraft.patch(baseParsed, input)),
                ] as const,
              catch: (cause) => new FSUtil.FileSystemError({ method: "config.update", cause }),
            })
            if (!current && nextRaw === ConfigDraft.normalize(baseRaw)) return undefined
            if (current?.status === "writing" && nextRaw === current.raw) return undefined
            const info = yield* parseInfo(nextParsed, target).pipe(
              Effect.mapError((cause) => new FSUtil.FileSystemError({ method: "config.update", cause })),
            )
            if (!info) return yield* new FSUtil.FileSystemError({ method: "config.update" })
            const generation = (generations.get(target) ?? 0) + 1
            generations.set(target, generation)
            raw.set(target, nextRaw)
            parsed.set(target, nextParsed)
            present.add(target)
            unreadable.delete(target)
            const document = new Document({ type: "document", path: AbsolutePath.make(target), info })
            pending.set(target, {
              raw: nextRaw,
              parsed: nextParsed,
              document,
              generation,
              status: "writing",
              ...(input.plugin !== undefined || current?.pluginsChanged ? { pluginsChanged: true } : {}),
            })
            configs = ConfigDraft.merge({
              entries: configs,
              previous: configs,
              pending,
              unreadable,
              directory,
              project,
            })
            if (input.plugin !== undefined) pluginRevision++
            stateVersion += 1
            return target
          }),
        )
        if (file === undefined) return
        yield* bus.publish(Event.Updated, {})
        yield* wake(file).pipe(Effect.catchCause(() => Effect.void))
      })

      return Service.of({
        entries: Effect.fnUntraced(function* () {
          return sameDirectory(directory, projectConfig) ||
            sources.project.some((root) => root.present && sameDirectory(root.path, projectConfig))
            ? configs
            : configs.filter((entry) => entry.type !== "directory" || !sameDirectory(entry.path, projectConfig))
        }),
        pluginRevision: () => pluginRevision,
        pluginScope: (entry) => {
          if (!("path" in entry) || !entry.path) return "location"
          const file = entry.path
          const inDirectory = (directory: string) =>
            sameDirectory(file, directory) || ConfigDraft.isGlobalFile(file, directory)
          if (
            (sources.system && inDirectory(sources.system.path)) ||
            (sources.preferences && sameDirectory(file, sources.preferences))
          )
            return "managed"
          if (sources.global && inDirectory(sources.global)) return "global"
          if (inDirectory(project) || inDirectory(projectConfig)) return "project"
          return "location"
        },
        compatibility: () =>
          Effect.all({
            claude: Effect.filter(sources.claude, fs.isDir),
            agents: Effect.filter(sources.agents, fs.isDir),
          }),
        changes: () => Stream.fromPubSub(updates),
        update,
        integration: Effect.fn("Config.integration")(function* (integrationID, document) {
          if (isDeepStrictEqual(integrations.get(integrationID), document)) return
          integrations.delete(integrationID)
          if (document) integrations.set(integrationID, document)
          yield* reload().pipe(
            Effect.provide(context),
            Effect.catchCause((cause) => Effect.logError("failed to reload config", { cause })),
          )
        }),
      })
    }),
  )

export function configured(options?: Options) {
  return makeLocationNode({
    service: Service,
    layer: layer(options),
    deps: [
      Watcher.node,
      Bus.node,
      FSUtil.node,
      Global.node,
      Location.node,
      Credential.node,
      WellKnown.node,
      AppProcess.node,
    ],
  })
}

export const node = configured()
