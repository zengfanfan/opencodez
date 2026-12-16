import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, untrack, type Accessor } from "solid-js"
import { createStore } from "solid-js/store"
import { render } from "solid-js/web"
import { Option, Predicate } from "effect"
import { uuid } from "@opencode/util/uuid"
import type { Bridge, BridgeProjectPlugin, BridgeProjectScope } from "@opencode/plugin/gui/host"
import type { OpenCodeEvent, PluginInfo } from "@opencode/client/promise"
import type { ServerSDK } from "@/runtime/server/client"
import { builtins } from "./builtins"
import { decodeProjectViewMessage, projectFrameDocument } from "./project-frame"
import {
  initialProjectBundles,
  projectBundleViews,
  transitionProjectBundles,
  type ProjectBundle,
  type ProjectBundles,
} from "./project-plugins-machine"
import { type useProjectSurfaces, type ProjectCommandItem } from "./project-surfaces"

const builtinIDs = new Set(builtins.map((entry) => entry.id))

export type ProjectPluginTarget = Omit<BridgeProjectScope, "lease"> & { bridge: NonNullable<Bridge["projectPlugin"]> }

export type ProjectPluginServer = {
  readonly api: Pick<ServerSDK["api"], "plugin">
  readonly connection: Pick<ServerSDK["connection"], "status" | "attempt">
  readonly event: {
    on(
      type: "plugin.updated",
      listener: (event: Extract<OpenCodeEvent, { type: "plugin.updated" }>) => void,
    ): VoidFunction
  }
}

function eligible(row: PluginInfo) {
  return (
    row.state.status === "active" &&
    row.features.projectGui &&
    !!row.id &&
    !builtinIDs.has(row.id) &&
    row.source.type !== "builtin" &&
    row.source.type !== "sdk" &&
    row.enablement?.globalEnabled !== false &&
    row.enablement?.projectEnabled !== false &&
    !row.enablement?.projectBlocked
  )
}

export function createProjectRegion(
  target: ProjectPluginTarget,
  server: ProjectPluginServer,
  surfaces: ReturnType<typeof useProjectSurfaces>,
) {
  const holder = document.createElement("div")
  const lifetime = new AbortController()
  holder.style.display = "none"
  document.body.append(holder)
  const [visible, setVisible] = createSignal(false)
  const [run, setRun] = createSignal<VoidFunction>()

  const dispose = render(
    () => (
      <ProjectRegion
        target={target}
        server={server}
        surfaces={surfaces}
        visible={visible}
        focus={(focus) => setRun(() => focus)}
      />
    ),
    holder,
  )

  onCleanup(() => {
    lifetime.abort()
    dispose()
    holder.remove()
  })

  return {
    focus: () => run()?.(),
    mount(anchor: HTMLDivElement) {
      if (lifetime.signal.aborted) return () => undefined

      // Keep the iframe connected when moving it between the open tab and its hidden holding area.
      if (Predicate.isFunction(anchor.moveBefore)) anchor.moveBefore(holder, null)
      else anchor.append(holder)
      holder.style.display = "contents"
      setVisible(true)

      return () => {
        if (lifetime.signal.aborted) return

        setVisible(false)
        holder.style.display = "none"

        if (holder.isConnected && Predicate.isFunction(document.body.moveBefore)) document.body.moveBefore(holder, null)
        else document.body.append(holder)
      }
    },
  }
}

function ProjectRegion(props: {
  target: ProjectPluginTarget
  server: ProjectPluginServer
  surfaces: ReturnType<typeof useProjectSurfaces>
  visible: Accessor<boolean>
  focus: (run: VoidFunction) => void
}) {
  const server = props.server

  const scope: BridgeProjectScope = {
    directory: props.target.directory,
    projectID: props.target.projectID,
    lease: uuid(),
  }

  const location = { directory: scope.directory }
  const [disabled, setDisabled] = createSignal<ReadonlySet<string>>()
  const [commands, setCommands] = createStore<Record<string, ProjectCommandItem | undefined>>({})
  const [state, setState] = createSignal<ProjectBundles>(initialProjectBundles)
  let refresh: AbortController | undefined
  const views = createMemo(() => projectBundleViews(state()))

  const surface = props.surfaces?.register({
    scope,
    disabled,
    commands: () => Object.values(commands).flatMap((item) => item ?? []),
    views: () => views().map((view) => ({ ...scope, id: view.id, revision: view.bundle.revision })),
  })

  onCleanup(() => surface?.release())

  if (surface) {
    props.focus(surface.focus)
    createEffect(() => {
      if (props.visible()) surface.show()
      else surface.release()
    })
  }

  function refreshViews() {
    refresh?.abort()
    refresh = undefined

    if (server.connection.status() !== "connected") {
      setDisabled(undefined)
      setState((current) => transitionProjectBundles(current, { type: "disconnected" }))

      return
    }

    const next = transitionProjectBundles(untrack(state), { type: "refresh" })

    if (next.type !== "reading") return
    setState(next)
    const { attempt } = next
    const controller = new AbortController()
    refresh = controller
    const timeout = setTimeout(() => controller.abort(), 8_000)
    void server.api.plugin
      .list({ location }, { signal: controller.signal })
      .then(async ({ data }) => {
        if (controller.signal.aborted) return
        // A disabled plugin may have no GUI metadata on a cold start. Match the server ID.
        setDisabled(new Set(data.flatMap((row) => {
          if (!row.id) return []
          const rules = row.enablement

          return row.state.status === "disabled" || rules?.projectBlocked || rules?.projectEnabled === false
            ? [row.id]
            : []
        })))
        const ids = new Set(data.flatMap((row) => (row.id && eligible(row) ? [row.id] : [])))
        setState((current) => transitionProjectBundles(current, { type: "listed", attempt, ids }))

        const results = await Promise.allSettled(
          [...ids].map(async (id) => ({
            id,
            bundle: (await server.api.plugin.gui({ location, id }, { signal: controller.signal })).data,
          })),
        )

        const bundles = results.flatMap((result) =>
          result.status === "fulfilled" && result.value.bundle.format === "project-view" ? [result.value] : [],
        )

        setState((current) =>
          transitionProjectBundles(current, {
            type: "loaded",
            attempt,
            views: controller.signal.aborted ? [] : bundles,
          }),
        )
      })
      .catch(() => {
        if (refresh !== controller) return
        setDisabled(undefined)
        setState((current) => transitionProjectBundles(current, { type: "failed", attempt }))
      })
      .finally(() => clearTimeout(timeout))
  }

  createEffect(on([server.connection.status, server.connection.attempt], refreshViews))
  onCleanup(
    server.event.on("plugin.updated", (event) => {
      if (!event.location?.directory || event.location.directory === scope.directory) refreshViews()
    }),
  )
  onCleanup(() => {
    setState((current) => transitionProjectBundles(current, { type: "disposed" }))
    refresh?.abort()
    refresh = undefined
  })

  return (
    <Show when={views().length > 0}>
      <div class="flex max-h-36 shrink-0 gap-2 overflow-auto">
        <For each={views()}>
          {(view) => (
            <ProjectPluginView
              server={server}
              view={view}
              plugin={{ ...scope, id: view.id, revision: view.bundle.revision }}
              focus={() => surface?.focus()}
              active={() => !!surface?.active()}
              notify={props.target.bridge.notify}
              setCommand={(id, item) => setCommands(id, item)}
            />
          )}
        </For>
      </div>
    </Show>
  )
}

function ProjectPluginView(props: {
  readonly server: ProjectPluginServer
  readonly view: ProjectBundle
  readonly plugin: BridgeProjectPlugin
  readonly focus: () => void
  readonly active: () => boolean
  readonly notify: NonNullable<Bridge["projectPlugin"]>["notify"]
  readonly setCommand: (id: string, item: ProjectCommandItem | undefined) => void
}) {
  const server = props.server
  const source = projectFrameDocument()
  const frameID = uuid()
  const lifetime = new AbortController()
  const registered = new Set<string>()
  let port: MessagePort | undefined

  function close() {
    lifetime.abort()
    port?.close()

    for (const key of registered) props.setCommand(key, undefined)
    registered.clear()
  }

  function attach(element: HTMLIFrameElement) {
    // A navigation out of the original document revokes it permanently.
    if (port) return close()

    if (lifetime.signal.aborted || !element.contentWindow) return
    const channel = new MessageChannel()
    port = channel.port1
    port.onmessage = (event) => {
      if (lifetime.signal.aborted) return
      const message = Option.getOrUndefined(decodeProjectViewMessage(event.data))

      if (!message) return

      if (message.type === "focused") return props.focus()

      if (message.type === "notify") {
        const respond = (ok: boolean) => {
          if (!lifetime.signal.aborted) port?.postMessage({ type: "notification.result", request: message.request, ok })
        }

        if (!props.active()) return respond(false)
        void props
          .notify({ plugin: props.plugin, title: message.title, body: message.body }, lifetime.signal)
          .then(respond, () => respond(false))

        return
      }

      const command = `project-plugin.${frameID}.${message.id}`

      if (message.type === "removed") {
        registered.delete(command)
        props.setCommand(command, undefined)

        return
      }

      if (registered.size >= 64 && !registered.has(command)) return
      registered.add(command)
      props.setCommand(command, {
        command,
        plugin: props.plugin,
        label: message.label,
        menu: message.menu,
        run: () => {
          if (lifetime.signal.aborted || !props.active() || !registered.has(command)) return
          const location = { directory: props.plugin.directory }
          void server.api.plugin.gui({ location, id: props.plugin.id }, { signal: lifetime.signal }).then(
            ({ data }) => {
              if (lifetime.signal.aborted || !props.active() || !registered.has(command)) return

              if (data.format === "project-view" && data.revision === props.plugin.revision)
                port?.postMessage({ type: "command", id: message.id })
            },
            () => undefined,
          )
        },
      })
    }

    // A sandboxed document has an opaque origin. Only the retained frame window gets this one-shot port.
    element.contentWindow.postMessage("opencode:project-plugin", "*", [channel.port2])
    port.postMessage({ type: "initialize", code: props.view.bundle.code, options: props.view.bundle.options })
  }

  onCleanup(close)

  return (
    <iframe
      title={props.view.id}
      sandbox="allow-scripts"
      srcdoc={source}
      class="h-28 min-w-0 flex-1 border-0"
      onLoad={(event) => attach(event.currentTarget)}
    />
  )
}
