import type { SessionMessageAssistantTool } from "@opencode/client/promise"
import type { SessionDocument } from "../document"
import { CURRENT_SESSION_ID, STORY_MODEL, STORY_TIME } from "../storybook/current-session-fixtures"
import { storyPatchFile } from "../storybook/current-session-scenarios"

const base = STORY_TIME

const readTool = (id: string, created: number, completed: number): SessionMessageAssistantTool => ({
  id,
  type: "tool",
  name: "read",
  state: {
    status: "completed",
    input: { path: "src/settings/general.tsx" },
    content: [{ type: "text", text: "export const row = true" }],
    metadata: {},
  },
  time: { created, ran: created + 1_000, completed },
})

const patchTool: SessionMessageAssistantTool = {
  id: "tool_part_time_patch",
  type: "tool",
  name: "patch",
  state: {
    status: "completed",
    input: { patchText: "Update two files" },
    content: [{ type: "text", text: "Applied patch to 2 files" }],
    metadata: { files: [storyPatchFile("src/first.ts"), storyPatchFile("src/second.ts")] },
  },
  time: { created: base + 20 * 60_000, ran: base + 20 * 60_000 + 1_000, completed: base + 20 * 60_000 + 30_000 },
}

const failedTool: SessionMessageAssistantTool = {
  id: "tool_part_time_failed",
  type: "tool",
  name: "webfetch",
  state: {
    status: "error",
    input: { url: "https://example.com/missing" },
    error: { type: "ToolExecutionError", message: "The page could not be fetched" },
    metadata: {},
  },
  time: { created: base + 30 * 60_000, ran: base + 30 * 60_000 + 1_000 },
}

const customTool: SessionMessageAssistantTool = {
  id: "tool_part_time_custom",
  type: "tool",
  name: "custom_mcp_probe",
  state: {
    status: "completed",
    input: { target: "timeline" },
    content: [{ type: "text", text: "probe ok" }],
    metadata: {},
  },
  time: { created: base + 40 * 60_000, ran: base + 40 * 60_000 + 1_000, completed: base + 40 * 60_000 + 2_000 },
}

/**
 * One turn exercises every label case: a shown prose time, same-minute omissions, a code-first time on its own line,
 * a two-file change, a failed tool, and an unknown tool. A second turn has two thoughts on their own rows.
 */
export const partTimeDocument: SessionDocument = {
  sessionID: CURRENT_SESSION_ID,
  status: { type: "idle" },
  diffs: [],
  messages: [
    {
      id: "msg_part_time_user",
      type: "user",
      text: "Show the timestamp rules.",
      time: { created: base },
    },
    {
      id: "msg_part_time_assistant",
      type: "assistant",
      agent: "build",
      model: STORY_MODEL,
      content: [
        { type: "text", text: "The first reply starts the turn." },
        readTool("tool_part_time_first", base + 40_000, base + 50_000),
        { type: "text", text: "A second reply stays on the same minute." },
        readTool("tool_part_time_second", base + 10 * 60_000 + 50_000, base + 11 * 60_000 + 20_000),
        { type: "text", text: "```ts\nconst first = 1\n```" },
        readTool("tool_part_time_third", base + 12 * 60_000, base + 12 * 60_000 + 30_000),
        { type: "text", text: "A third reply repeats the minute and is omitted." },
        patchTool,
        { type: "text", text: "```ts\nconst omitted = true\n```" },
        failedTool,
        customTool,
      ],
      time: {
        created: base + 500,
        firstToken: base + 30_000,
        completed: base + 41 * 60_000,
      },
    },
    {
      id: "msg_part_time_thoughts_user",
      type: "user",
      text: "Think it through.",
      time: { created: base + 45 * 60_000 },
    },
    {
      id: "msg_part_time_thoughts",
      type: "assistant",
      agent: "build",
      model: STORY_MODEL,
      content: [
        { type: "reasoning", text: "First thought.", time: { created: base + 46 * 60_000 } },
        { type: "reasoning", text: "Second thought.", time: { created: base + 47 * 60_000 } },
      ],
      time: { created: base + 46 * 60_000, firstToken: base + 46 * 60_000 },
    },
    { id: "msg_part_time_idle", type: "idle", outcome: "succeeded", time: { created: base + 48 * 60_000 } },
  ],
}

/**
 * One prose turn whose first segment starts after the opener's minute, so it keeps its label and floats beside the
 * first line. The reply is long enough to wrap, which shows the float ending above the second line. A subagent report
 * arrives a minute later, so its notice row keeps its own label.
 */
export const partTimeProseDocument: SessionDocument = {
  sessionID: CURRENT_SESSION_ID,
  status: { type: "idle" },
  diffs: [],
  messages: [
    {
      id: "msg_part_time_prose_user",
      type: "user",
      text: "Explain the layout.",
      time: { created: base },
    },
    {
      id: "msg_part_time_prose_assistant",
      type: "assistant",
      agent: "build",
      model: STORY_MODEL,
      content: [
        {
          type: "text",
          text: "The timestamp floats beside the first line of a reply, so wrapping text returns to the left edge and the body keeps its full width for every later line in the same paragraph.",
        },
        readTool("tool_part_time_prose_read", base + 6 * 60_000, base + 6 * 60_000 + 20_000),
      ],
      time: { created: base + 5 * 60_000, firstToken: base + 5 * 60_000, completed: base + 7 * 60_000 },
    },
    {
      id: "msg_part_time_prose_report",
      type: "synthetic",
      description: "Review the layout",
      text: '<subagent sessionID="ses_part_time_prose_child" state="completed" description="Review the layout">\nThe reply wraps cleanly.\n</subagent>',
      metadata: {
        source: "subagent",
        childID: "ses_part_time_prose_child",
        agent: "explore",
        state: "completed",
      },
      time: { created: base + 8 * 60_000 },
    },
    { id: "msg_part_time_prose_idle", type: "idle", outcome: "succeeded", time: { created: base + 9 * 60_000 } },
  ],
}
