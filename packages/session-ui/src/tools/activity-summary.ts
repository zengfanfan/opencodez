import type { SessionMessageAssistantTool as Tool } from "@opencode/client/promise"
import { currentToolFailed, currentToolMetadata, toolStopped } from "../message/current-tool-state"

// Completed shell calls carry their process outcome in metadata. A user stop can also carry a nonzero exit.
export function failedCall(tool: Tool) {
  if (tool.state.status === "streaming" || tool.state.status === "running") return false

  const meta = currentToolMetadata(tool)

  if (toolStopped(tool) || meta.interrupted === true || meta.status === "killed") return false

  const call = tool.name === "bash" ? { ...tool, name: "shell" } : tool

  return currentToolFailed(call) || (call.name === "shell" && meta.status === "timeout")
}

export function countedNames(names: string[]) {
  const counts = new Map<string, number>()
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1)

  return Array.from(counts, ([name, count]) => (count > 1 ? name + " ×" + count : name))
}

// Only join consecutive successful calls. A pending or failed row must stay directly visible.
export function joinsSearch(previous: Tool, next: Tool) {
  return (
    previous.name === next.name &&
    ["grep", "glob", "list"].includes(next.name) &&
    previous.state.status === "completed" &&
    next.state.status === "completed"
  )
}
