import { createSignal } from "solid-js"
import { storyDocument, storyTool } from "../../storybook/current-session-scenarios"
import { CurrentSessionProviders } from "../../storybook/current-session-story"
import { CurrentContextToolGroup } from "../../tools/tool-renderer"
import { ContextGroup } from "./context-group"

export default {
  title: "OpenCode/Work/Activity summary",
  id: "activity-summary",
  component: ContextGroup,
}

function Calls(props: { next: boolean; exit: number }) {
  const [open, setOpen] = createSignal(false)
  const tools = [
    storyTool("first", "grep", "completed", { pattern: "alpha" }),
    storyTool("second", "grep", "completed", { pattern: "beta" }),
    ...(props.exit ? [] : [storyTool("third", "grep", "completed", { pattern: "gamma" })]),
    // A shell call can be complete even when the command itself failed.
    storyTool("command", "shell", "completed", { command: "node check.js" }, { metadata: { exit: props.exit } }),
  ]

  return (
    <section aria-label={props.exit ? "Failure" : "Success"} style={{ width: "280px" }}>
      <CurrentSessionProviders document={storyDocument(tools)}>
        {props.next ? (
          <div data-timeline="next">
            <ContextGroup parts={tools} open={open()} onOpenChange={setOpen} />
          </div>
        ) : (
          <CurrentContextToolGroup parts={tools} busy={false} open={open()} onOpenChange={setOpen} />
        )}
      </CurrentSessionProviders>
    </section>
  )
}

export const Narrow = {
  args: { next: false },
  render: (args: { next: boolean }) => (
    <>
      <Calls next={args.next} exit={1} />
      <Calls next={args.next} exit={0} />
    </>
  ),
}
