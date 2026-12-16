import { expect, test } from "bun:test"
import type { PluginInfo } from "@opencode/client"
import { pluginSettingsRows } from "./plugin-settings-rows"

test("a plugin keeps its position when disabled, desktop-only, or enabled again", () => {
  const entry = (id: string, status: "active" | "disabled" = "active"): PluginInfo => ({
    id,
    source: { type: "package", target: id },
    features: {},
    state: { status },
  })

  const a = entry("alpha")
  const c = entry("charlie")
  const expected = ["alpha", "bravo", "charlie"]

  for (const rows of [
    pluginSettingsRows([a, entry("bravo"), c], []),
    pluginSettingsRows([a, c, entry("bravo", "disabled")], []),
    pluginSettingsRows([a, c], ["bravo"]),
    pluginSettingsRows([entry("bravo"), a, c], []),
  ]) {
    expect(rows.map((row) => row.name)).toEqual(expected)
  }
})
