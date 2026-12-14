import type { IconProps } from "@opencode/ui/icon"

// Both timelines use the same artwork for a call, whether standalone or inside a group.
export const toolIcons = {
  group: "bullet-list",
  thought: "brain",
  read: "file-document",
  list: "folder",
  glob: "magnifying-glass",
  grep: "magnifying-glass-menu",
  websearch: "globe",
  webfetch: "link",
  subagent: "fork",
  shell: "terminal",
  failed: "outline-hexagonal-warning",
  stopped: "stop",
} as const satisfies Record<string, IconProps["name"]>

export function searchIcon(name: string) {
  if (name === "list") return toolIcons.list
  if (name === "glob") return toolIcons.glob

  return toolIcons.grep
}
