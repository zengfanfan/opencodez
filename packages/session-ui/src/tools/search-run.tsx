import { searchIcon } from "./tool-icons"
import type { SessionMessageAssistantTool } from "@opencode/client/promise"
import { useI18n } from "@opencode/ui/context/i18n"
import { For, Show, type JSX } from "solid-js"
import { BasicTool } from "../components/basic-tool"

export function SearchRun(props: {
  tools: SessionMessageAssistantTool[]
  open?: boolean
  onOpenChange: (open: boolean) => void
  children: (tool: SessionMessageAssistantTool) => JSX.Element
}) {
  const i18n = useI18n()
  const name = () => props.tools[0]!.name
  const title = () => i18n.t(name() === "list" ? "ui.tool.list" : name() === "glob" ? "ui.tool.glob" : "ui.tool.grep")

  function Rows() {
    return <For each={props.tools}>{props.children}</For>
  }

  // A disclosure for one or two searches would take almost as much space as the calls themselves.
  return (
    <Show when={props.tools.length >= 3} fallback={<Rows />}>
      <BasicTool
        compact
        hasContent
        icon={searchIcon(name())}
        open={props.open}
        onOpenChange={props.onOpenChange}
        trigger={{ title: title(), subtitle: "×" + props.tools.length }}
      >
        <div data-slot="search-run">
          <Rows />
        </div>
      </BasicTool>
    </Show>
  )
}
