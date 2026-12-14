import { CurrentSessionProviders } from "../../storybook/current-session-story"
import { storyDocument } from "../../storybook/current-session-scenarios"
import { ShellTool } from "./shell"

export default {
  title: "OpenCode/Work/Shell outcomes",
  id: "timeline-shell",
  component: ShellTool,
}

export const LongCommands = {
  render: () => {
    const input = { command: "echo " + "long-command-".repeat(10) }

    return (
      <CurrentSessionProviders document={storyDocument([])}>
        <div data-timeline="next" style={{ width: "280px" }}>
          <ShellTool tool="shell" input={input} status="completed" metadata={{ exit: 1 }} />
          <ShellTool tool="shell" input={input} status="completed" metadata={{ interrupted: true }} />
          <ShellTool tool="shell" input={input} status="completed" metadata={{ timeout: true }} />
        </div>
      </CurrentSessionProviders>
    )
  },
}
