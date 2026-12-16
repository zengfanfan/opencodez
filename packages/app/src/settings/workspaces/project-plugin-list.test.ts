import { expect, test } from "bun:test"
import type { PluginInfo } from "@opencode/client"
import { projectPluginLists } from "./project-plugin-list"

function entry(target: string, input: Partial<PluginInfo> = {}): PluginInfo {
  return {
    id: target,
    source: { type: "package", target },
    features: {},
    state: { status: "active" },
    ...input,
  }
}

test("the shared list uses the project's disabled row and an override is shown only once", () => {
  const shared = entry("shared")
  const overridden = entry("base-package", { id: "override" })
  const onlyGlobal = entry("no-location-yet", { state: { status: "disabled" } })

  const projectShared = entry("shared", {
    state: { status: "disabled" },
    enablement: { globalEnabled: false, projectEnabled: true },
  })

  const replacement = entry("project-package", { id: "override" })
  const failed = entry("failed-in-project", { id: undefined, state: { status: "failed", error: "Load failed" } })

  const rows = projectPluginLists(
    [shared, overridden, onlyGlobal, entry("failed-in-project")],
    [projectShared, replacement, failed],
  )

  expect(rows.global).toEqual([
    { plugin: failed, local: true },
    { plugin: onlyGlobal, local: false },
    { plugin: projectShared, local: true },
  ])
  expect(rows.project).toEqual([{ plugin: replacement, local: true }])
})
