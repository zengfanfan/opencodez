import type { PluginInfo } from "@opencode/client"
import { pluginLabel } from "@/providers/catalog/plugin"

function sourceKey(plugin: PluginInfo) {
  if (plugin.source.type === "local") return `local:${plugin.source.path}`

  if (plugin.source.type === "package") return `package:${plugin.source.target}`

  return undefined
}

export function projectPluginKey(plugin: PluginInfo) {
  return plugin.id ? `id:${plugin.id}` : (sourceKey(plugin) ?? pluginLabel(plugin))
}

export function projectPluginLists(global: readonly PluginInfo[], local: readonly PluginInfo[]) {
  const visible = local.filter((plugin) => plugin.source.type !== "builtin")
  const byID = new Map(visible.flatMap((plugin) => (plugin.id ? [[plugin.id, plugin] as const] : [])))

  const bySource = new Map(
    visible.flatMap((plugin) => {
      const key = sourceKey(plugin)

      return key ? [[key, plugin] as const] : []
    }),
  )

  const shared = new Set<PluginInfo>()

  const globalRows = global.flatMap((plugin) => {
    if (plugin.source.type === "builtin") return []

    const source = sourceKey(plugin)
    const fromSource = source ? bySource.get(source) : undefined

    const match =
      (plugin.id ? byID.get(plugin.id) : undefined) ??
      (!plugin.id || !fromSource?.id ? fromSource : undefined)

    if (!match) return [{ plugin, local: false }]

    // An override with the same ID and a different source has just this project's row.
    if (shared.has(match) || source !== sourceKey(match)) return []

    shared.add(match)

    return [{ plugin: match, local: true }]
  })

  const sort = (a: { plugin: PluginInfo }, b: { plugin: PluginInfo }) =>
    pluginLabel(a.plugin).localeCompare(pluginLabel(b.plugin))

  return {
    global: globalRows.sort(sort),
    project: visible.flatMap((plugin) => (shared.has(plugin) ? [] : [{ plugin, local: true }])).sort(sort),
  }
}
