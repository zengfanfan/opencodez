import { CurrentSessionProviders } from "../storybook/current-session-story"
import { timelinePresets } from "./detail"
import { partTimeDocument, partTimeProseDocument } from "./part-time-fixture"
import { SessionTimeline } from "./session-timeline"

export default {
  title: "OpenCode/Conversation/Part time",
  id: "current-session-part-time",
  component: SessionTimeline,
  parameters: { layout: "fullscreen" },
}

const detailed = timelinePresets.find((preset) => preset.id === "detailed")!.value

const everything = timelinePresets.find((preset) => preset.id === "everything")!.value

const document = partTimeDocument

export const Current = {
  render: () => (
    <CurrentSessionProviders document={document}>
      <SessionTimeline document={document} />
    </CurrentSessionProviders>
  ),
}

export const CurrentFileGroup = {
  render: () => (
    <CurrentSessionProviders document={document}>
      <SessionTimeline document={document} timelineDetail={detailed} />
    </CurrentSessionProviders>
  ),
}

export const CurrentEverything = {
  render: () => (
    <CurrentSessionProviders document={document}>
      <SessionTimeline document={document} timelineDetail={everything} />
    </CurrentSessionProviders>
  ),
}

export const CurrentProse = {
  render: () => (
    <CurrentSessionProviders document={partTimeProseDocument}>
      <SessionTimeline document={partTimeProseDocument} />
    </CurrentSessionProviders>
  ),
}
