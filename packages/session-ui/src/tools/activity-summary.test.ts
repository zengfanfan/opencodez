import { expect, test } from "bun:test"
import { storyTool } from "../storybook/current-session-scenarios"
import { countedNames, failedCall, joinsSearch } from "./activity-summary"

test("counts repeated tools in order of first use", () => {
  expect(countedNames(["Read", "Grep", "Read", "Shell", "Grep"])).toEqual(["Read ×2", "Grep ×2", "Shell"])
})

test("only consecutive completed searches of the same type can share a row", () => {
  for (const name of ["grep", "glob", "list"]) {
    const first = storyTool("first", name, "completed", {})
    expect(joinsSearch(first, storyTool("second", name, "completed", {}))).toBe(true)
    for (const status of ["running", "streaming", "error"] as const) {
      const other = storyTool("other", name, status, {})
      expect(joinsSearch(first, other)).toBe(false)
      expect(joinsSearch(other, first)).toBe(false)
    }
    expect(joinsSearch(first, storyTool("other", name === "list" ? "grep" : "list", "completed", {}))).toBe(false)
  }
  const shell = storyTool("shell", "shell", "completed", {})
  expect(joinsSearch(shell, shell)).toBe(false)
})

test("counts genuine errors and timeouts without treating cancellation as failure", () => {
  const shell = (metadata: Record<string, string | number | boolean>) =>
    storyTool("cmd", "shell", "completed", {}, { metadata })
  expect(failedCall(storyTool("old", "bash", "completed", {}, { metadata: { exit: 2 } }))).toBe(true)
  expect(failedCall(storyTool("busy", "shell", "running", {}, { metadata: { exit: 1 } }))).toBe(false)
  expect(failedCall(shell({ exit: 0 }))).toBe(false)
  expect(failedCall(shell({ exit: 1 }))).toBe(true)
  expect(failedCall(shell({ status: "timeout" }))).toBe(true)
  expect(failedCall(shell({ timeout: true }))).toBe(true)
  expect(failedCall(shell({ interrupted: true, exit: 130 }))).toBe(false)
  expect(failedCall(shell({ status: "killed", exit: 1 }))).toBe(false)
  expect(failedCall(storyTool("cmd", "shell", "error", {}, { error: "Command cancelled" }))).toBe(false)
  expect(failedCall(storyTool("search", "grep", "error", {}))).toBe(true)
  expect(failedCall(storyTool("run", "execute", "completed", {}, { metadata: { error: true } }))).toBe(true)
})
