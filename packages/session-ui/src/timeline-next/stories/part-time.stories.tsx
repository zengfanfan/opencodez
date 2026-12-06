import { CurrentSessionProviders } from "../../storybook/current-session-story"
import { timelinePresets } from "../../timeline/detail"
import { partTimeDocument, partTimeProseDocument } from "../../timeline/part-time-fixture"
import { NextSessionTimeline } from "./session-timeline"

export default {
  title: "OpenCode/Timeline/Part time",
  id: "next-session-part-time",
  parameters: { layout: "fullscreen" },
}

const detailed = timelinePresets.find((preset) => preset.id === "detailed")!.value

export const Detailed = {
  render: () => (
    <CurrentSessionProviders document={partTimeDocument}>
      <NextSessionTimeline document={partTimeDocument} timelineDetail={detailed} />
    </CurrentSessionProviders>
  ),
}

export const Prose = {
  render: () => (
    <CurrentSessionProviders document={partTimeProseDocument}>
      <NextSessionTimeline document={partTimeProseDocument} timelineDetail={detailed} />
    </CurrentSessionProviders>
  ),
}
