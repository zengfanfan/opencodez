import type { PluginInfo } from "@opencode/client"
import { pluginLabel } from "@/providers/catalog/plugin"

// Disabled plugins can move to the end of the server response or only be known to the desktop.
export function pluginSettingsRows(plugins: readonly PluginInfo[], desktopOnly: readonly string[]) {
  const rows = plugins.map((plugin) => ({ id: plugin.id, name: pluginLabel(plugin), plugin }))

  return [...rows, ...desktopOnly.map((id) => ({ id, name: id }))].sort((a, b) => a.name.localeCompare(b.name))
}
