import type { OpenCodeClient } from "@opencode/client"
import type { BridgeProjectMenuItem, BridgeProjectPlugin, BridgeProjectScope } from "@opencode/plugin/gui/host"
import type { MenubarEntry } from "../native/menu"

type Listing = {
  readonly scope?: BridgeProjectScope
  readonly views: readonly BridgeProjectPlugin[]
  readonly items: readonly BridgeProjectMenuItem[]
}

type WindowMenu =
  | { readonly status: "checking"; readonly input: Listing; readonly cancel: AbortController }
  | { readonly status: "ready"; readonly input: Listing; readonly items: readonly BridgeProjectMenuItem[] }

function sameScope(expected: BridgeProjectScope | undefined, actual: BridgeProjectScope) {
  return (
    expected?.lease === actual.lease &&
    expected.directory === actual.directory &&
    expected.projectID === actual.projectID
  )
}

function hasView(listing: Listing | undefined, plugin: BridgeProjectPlugin) {
  return (
    !!listing &&
    sameScope(listing.scope, plugin) &&
    listing.views.some((view) => sameScope(view, plugin) && view.id === plugin.id && view.revision === plugin.revision)
  )
}

type Notification = { readonly plugin: BridgeProjectPlugin; readonly close: VoidFunction }

/** Validate against the app-owned server, including the bundle revision the requesting view runs. */
export async function authorizeProjectPlugin(
  client: OpenCodeClient | undefined,
  plugin: BridgeProjectPlugin,
  signal?: AbortSignal,
) {
  if (!client || signal?.aborted) return false
  const timeout = AbortSignal.timeout(5_000)
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
  const location = { directory: plugin.directory }

  try {
    const [resolved, listed] = await Promise.all([
      client.location.get({ location }, { signal: requestSignal }),
      client.plugin.list({ location }, { signal: requestSignal }),
    ])

    if (resolved.project.id !== plugin.projectID || requestSignal.aborted) return false

    if (
      !listed.data.some(
        (row) =>
          row.id === plugin.id &&
          row.state.status === "active" &&
          row.features.projectGui &&
          row.enablement?.globalEnabled !== false &&
          row.enablement?.projectEnabled !== false &&
          !row.enablement?.projectBlocked,
      )
    )
      return false
    const bundle = await client.plugin.gui({ id: plugin.id, location }, { signal: requestSignal })

    return !requestSignal.aborted && bundle.data.format === "project-view" && bundle.data.revision === plugin.revision
  } catch {
    return false
  }
}

/** The main-process end of the project bridge. Each trusted renderer publishes only its active surface. */
export function createProjectDesktop(input: {
  readonly client: () => OpenCodeClient | undefined
  readonly focused: () => number | undefined
  readonly publish: () => void
  readonly command: (window: number, command: string) => void
  readonly notify: (title: string, body: string | undefined, done: VoidFunction) => VoidFunction | undefined
}) {
  const windows = new Map<number, WindowMenu>()
  const notifications = new Map<number, Set<Notification>>()

  async function permit(plugin: BridgeProjectPlugin, signal?: AbortSignal) {
    const client = input.client()

    return (await authorizeProjectPlugin(client, plugin, signal)) && input.client() === client
  }

  function purgeNotifications(window: number, listing?: Listing) {
    const current = notifications.get(window)

    if (!current) return

    for (const notification of current) {
      if (hasView(listing, notification.plugin)) continue
      current.delete(notification)
      notification.close()
    }

    if (current.size === 0) notifications.delete(window)
  }

  function forget(window: number) {
    purgeNotifications(window)
    const current = windows.get(window)

    if (current?.status === "checking") current.cancel.abort()

    if (windows.delete(window)) input.publish()
  }

  function clear() {
    for (const window of windows.keys()) forget(window)
  }

  async function menus(window: number, listing: Listing) {
    purgeNotifications(window, listing)
    const old = windows.get(window)

    if (old?.status === "checking") old.cancel.abort()

    if (!listing.scope) return forget(window)
    const checking: WindowMenu = { status: "checking", input: listing, cancel: new AbortController() }
    windows.set(window, checking)

    // A switching window must not expose a menu from the previous project while the sidecar answers.
    if (!sameScope(old?.input.scope, listing.scope)) input.publish()

    const checks = new Map<string, Promise<boolean>>()

    const result = await Promise.all(
      listing.items.map(async (entry) => {
        if (!hasView(listing, entry.plugin) || !entry.command.startsWith("project-plugin.")) return
        const key = JSON.stringify([entry.plugin.id, entry.plugin.revision])
        const verify = checks.get(key) ?? permit(entry.plugin, checking.cancel.signal)
        checks.set(key, verify)

        return (await verify) ? entry : undefined
      }),
    )

    if (windows.get(window) !== checking) return
    windows.set(window, { status: "ready", input: listing, items: result.flatMap((entry) => entry ?? []) })
    input.publish()
  }

  async function invoke(window: number, entry: BridgeProjectMenuItem, snapshot: WindowMenu) {
    if (input.focused() !== window || windows.get(window) !== snapshot) return

    if (!(await permit(entry.plugin))) return

    if (input.focused() === window && windows.get(window) === snapshot) input.command(window, entry.command)
  }

  function entries(): readonly MenubarEntry[] {
    const window = input.focused()

    if (window === undefined) return []
    const snapshot = windows.get(window)

    if (snapshot?.status !== "ready") return []

    return snapshot.items.map((entry) => ({
      menu: "view",
      id: entry.command,
      label: entry.label,
      enabled: () => input.focused() === window && windows.get(window) === snapshot,
      run: () => void invoke(window, entry, snapshot),
    }))
  }

  async function notify(
    window: number,
    request: { plugin: BridgeProjectPlugin; title: string; body?: string },
    signal: AbortSignal,
  ) {
    const eligible = () =>
      !signal.aborted && input.focused() === window && hasView(windows.get(window)?.input, request.plugin)

    if (!eligible() || !(await permit(request.plugin, signal)) || !eligible()) return false

    const current = notifications.get(window) ?? new Set<Notification>()
    let resource: Notification | undefined
    let closed = false

    const close = input.notify(request.title, request.body, () => {
      closed = true

      if (resource) current.delete(resource)

      if (current.size === 0 && notifications.get(window) === current) notifications.delete(window)
    })

    if (!close || closed) return false
    resource = { plugin: request.plugin, close }
    current.add(resource)
    notifications.set(window, current)

    return true
  }

  return { menus, entries, notify, forget, clear }
}
