import type { PluginInfo } from "@opencode/client"
import { isLocationNotFoundError } from "@opencode/client/promise"
import { createMemo, onCleanup } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { usePlatform } from "@/runtime/platform/platform"
import { useServerSDK } from "@/runtime/server/client"
import { formatServerError } from "@/runtime/server/errors"
import { ServerConnection } from "@/runtime/server/registry"
import { createPluginSwitches } from "@/settings/plugin-switch"
import { createExtensionLoad } from "@/settings/extension-load"
import { showToast } from "@/shell/notifications/toast"
import { useWorkspaceLocation } from "@/workspaces/location"
import { pathKey } from "@/workspaces/path-key"
import { projectPluginKey, projectPluginLists } from "./project-plugin-list"

export function createProjectPlugins() {
  const language = useLanguage()
  const platform = usePlatform()
  const server = useServerSDK()
  const location = useWorkspaceLocation()
  const own = () => !!platform.plugins && ServerConnection.builtin(server.server)
  let disposed = false
  onCleanup(() => (disposed = true))

  // Load both lists together so inherited rows use the project's status and switch value.
  const lists = createExtensionLoad({
    key: () => location().directory,
    task: (directory, signal) =>
      Promise.all([
        server.api.plugin.list(undefined, { signal }),
        server.api.plugin.list({ location: { directory } }, { signal }).then(
          (result) => result.data,
          // oxlint-disable-next-line anti-slop/no-unknown-parameters -- the generated client rejects with an opaque error
          (error: unknown) => {
            if (isLocationNotFoundError(error)) return []
            throw error
          },
        ),
      ]),
  })

  const result = createMemo(() => {
    const view = lists.view()

    return view.status === "ready" ? view.value : undefined
  })

  const groups = createMemo(() => projectPluginLists(result()?.[0].data ?? [], result()?.[1] ?? []))

  const changed = (event: { location?: { directory: string } }) => {
    const global = result()?.[0].location.directory
    const source = event.location && pathKey(event.location.directory)

    // During initial loading the default Location's directory is not known yet.
    if (source && global && source !== pathKey(global) && source !== pathKey(location().directory)) return
    lists.invalidate()
  }

  onCleanup(server.event.on("plugin.updated", changed))
  onCleanup(server.event.on("config.updated", changed))

  const projectID = () => location().current?.project.id
  const requestKey = (plugin: PluginInfo) => JSON.stringify([projectID(), location().directory, projectPluginKey(plugin)])

  const switches = createPluginSwitches((key) =>
    result()?.[1].find((plugin) => requestKey(plugin) === key)?.enablement?.projectEnabled,
  )

  const checked = (plugin: PluginInfo) => switches.pending(requestKey(plugin)) ?? plugin.enablement?.projectEnabled ?? false

  const canToggle = (plugin: PluginInfo, local: boolean) =>
    own() && local && !!projectID() && !!plugin.id && !!plugin.enablement && plugin.source.type !== "sdk"

  const toggle = (plugin: PluginInfo, enabled: boolean) => {
    const id = plugin.id
    const project = projectID()

    if (!id || !project || !canToggle(plugin, true)) return

    const directory = location().directory
    const key = requestKey(plugin)
    const current = () => !disposed && requestKey(plugin) === key
    void switches
      .save(key, enabled, async (value) => {
        await server.api.experimental.config.update({
          location: { directory },
          plugin: { id, enabled: value, projectID: project },
        })

        if (current()) lists.invalidate()
      })
      // oxlint-disable-next-line anti-slop/no-unknown-parameters -- formatServerError normalizes the request rejection
      .catch((error: unknown) => {
        if (!current()) return
        lists.invalidate()
        showToast({
          variant: "error",
          title: language.t("common.requestFailed"),
          description: formatServerError(error, language.t),
        })
      })
  }

  return { view: lists.view, retry: lists.retry, groups, own, canToggle, checked, toggle }
}
