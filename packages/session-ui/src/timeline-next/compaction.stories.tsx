import { compactionManualDocument } from "../storybook/current-session-fixtures"
import { CurrentSessionProviders } from "../storybook/current-session-story"
import { CompactionMessage } from "./compaction"

export default {
  id: "timeline-next-compaction",
  title: "Timeline/Manual compaction",
  component: CompactionMessage,
}

export const Manual = {
  render: () => {
    const message = compactionManualDocument.messages.at(-1)
    if (message?.type !== "compaction") throw new Error("Expected a manual compaction")

    return (
      <CurrentSessionProviders document={compactionManualDocument}>
        <div data-timeline="next">
          <CompactionMessage message={message} error="" />
        </div>
      </CurrentSessionProviders>
    )
  },
}
