import { describe, expect, test } from "bun:test"
import type { SessionMessageAssistant, SessionMessageInfo } from "@opencode/client/promise"
import { TimelineRow } from "./timeline-row"
import { timelineTimeLabels } from "./time-labels"

const at = (day: number, hour: number, minute = 0, second = 0) =>
  new Date(2024, 2, day, hour, minute, second).getTime()

function assistant(
  id: string,
  content: SessionMessageAssistant["content"],
  time: { created: number; firstToken?: number; completed?: number },
): SessionMessageAssistant {
  return {
    id,
    type: "assistant",
    agent: "build",
    model: { id: "model", providerID: "provider" },
    content,
    time,
  }
}

function user(id: string, created: number): SessionMessageInfo {
  return { id, type: "user", text: "hello", time: { created } } satisfies SessionMessageInfo
}

function map(...messages: SessionMessageInfo[]) {
  return new Map(messages.map((message) => [message.id, message] as const))
}

const text = (value: string): SessionMessageAssistant["content"][number] => ({
  type: "text",
  text: value,
})

const reasoning = (created?: number): SessionMessageAssistant["content"][number] => ({
  type: "reasoning",
  text: "thought",
  time: created === undefined ? undefined : { created },
})

const tool = (id: string, created: number): SessionMessageAssistant["content"][number] => ({
  id,
  type: "tool",
  name: "read",
  state: { status: "completed", input: {}, metadata: {}, content: [{ type: "text", text: "ok" }] },
  time: { created },
})

const partRow = (userMessageID: string, messageID: string, partID: string) =>
  new TimelineRow.AssistantPart({
    userMessageID,
    group: { key: `${messageID}:${partID}`, type: "part", ref: { messageID, partID } },
    previousAssistantPart: false,
  })

const contextRow = (userMessageID: string, key: string, refs: { messageID: string; partID: string }[]) =>
  new TimelineRow.AssistantPart({
    userMessageID,
    group: { key, type: "context", refs },
    previousAssistantPart: false,
  })

const userRow = (userMessageID: string) => new TimelineRow.UserMessage({ userMessageID })

describe("timelineTimeLabels", () => {
  test("prints HH:MM on the same day and the date when it changes", () => {
    const first = assistant("a1", [tool("t1", at(5, 9, 15))], { created: at(5, 9, 0) })
    const second = assistant("a2", [tool("t2", at(6, 8, 5))], { created: at(6, 8, 0) })

    const sameDay = timelineTimeLabels({
      rows: [userRow("u1"), partRow("u1", "a1", "t1")],
      messageByID: map(user("u1", at(5, 9, 0)), first),
      locale: "en-US",
    })

    expect([...sameDay.values()].map((value) => value.label)).toEqual(["09:15"])

    const crossDay = timelineTimeLabels({
      rows: [userRow("u1"), partRow("u1", "a1", "t1"), partRow("u1", "a2", "t2")],
      messageByID: map(user("u1", at(5, 9, 0)), first, second),
      locale: "en-US",
    })

    expect([...crossDay.values()].map((value) => value.label)).toEqual(["09:15", "Mar 6 08:05"])
  })

  test("omits the first segment when it starts in the turn opener's minute", () => {
    const messages = map(
      user("u1", at(5, 9, 0)),
      assistant("a1", [tool("t1", at(5, 9, 0, 30)), tool("t2", at(5, 9, 2))], { created: at(5, 9, 0) }),
    )

    const labels = timelineTimeLabels({
      rows: [userRow("u1"), partRow("u1", "a1", "t1"), partRow("u1", "a1", "t2")],
      messageByID: messages,
      locale: "en-US",
    })

    expect(labels.has(TimelineRow.key(partRow("u1", "a1", "t1")))).toBe(false)
    expect(labels.get(TimelineRow.key(partRow("u1", "a1", "t2")))?.label).toBe("09:02")
  })

  test("shows the first segment when it starts in a later minute than the opener", () => {
    const messages = map(
      user("u1", at(5, 9, 0)),
      assistant("a1", [tool("t1", at(5, 9, 1))], { created: at(5, 9, 0) }),
    )

    const row = partRow("u1", "a1", "t1")
    const labels = timelineTimeLabels({ rows: [userRow("u1"), row], messageByID: messages, locale: "en-US" })

    expect(labels.get(TimelineRow.key(row))?.label).toBe("09:01")
  })

  test("keeps a later turn's first label when it differs from the previous turn", () => {
    const messages = map(
      user("u1", at(5, 9, 0)),
      assistant("a1", [tool("t1", at(5, 9, 1))], { created: at(5, 9, 0) }),
      user("u2", at(5, 9, 30)),
      assistant("a2", [tool("t2", at(5, 9, 31))], { created: at(5, 9, 30) }),
    )

    const labels = timelineTimeLabels({
      rows: [userRow("u1"), partRow("u1", "a1", "t1"), userRow("u2"), partRow("u2", "a2", "t2")],
      messageByID: messages,
      locale: "en-US",
    })

    expect(labels.get(TimelineRow.key(partRow("u1", "a1", "t1")))?.label).toBe("09:01")
    expect(labels.get(TimelineRow.key(partRow("u2", "a2", "t2")))?.label).toBe("09:31")
  })

  test("omits a repeat within the turn but keeps a later changed minute", () => {
    const messages = map(
      user("u1", at(5, 9, 0)),
      assistant("a1", [tool("t1", at(5, 9, 15)), tool("t2", at(5, 9, 15, 40)), tool("t3", at(5, 9, 16))], {
        created: at(5, 9, 0),
      }),
    )

    const labels = timelineTimeLabels({
      rows: [userRow("u1"), partRow("u1", "a1", "t1"), partRow("u1", "a1", "t2"), partRow("u1", "a1", "t3")],
      messageByID: messages,
      locale: "en-US",
    })

    expect(labels.has(TimelineRow.key(partRow("u1", "a1", "t1")))).toBe(true)
    expect(labels.has(TimelineRow.key(partRow("u1", "a1", "t2")))).toBe(false)
    expect(labels.get(TimelineRow.key(partRow("u1", "a1", "t3")))?.label).toBe("09:16")
  })

  test("starts a goal turn from its opener, so a cross-midnight segment keeps the date", () => {
    const goal = {
      id: "u_goal",
      type: "synthetic",
      text: "Goal kickoff",
      description: "Goal",
      metadata: { source: "goal" },
      time: { created: at(5, 23, 55) },
    } satisfies SessionMessageInfo

    const messages = map(goal, assistant("a1", [tool("t1", at(6, 0, 5))], { created: at(6, 0, 5) }))

    const labels = timelineTimeLabels({
      rows: [new TimelineRow.TurnGap({ userMessageID: "u_goal" }), partRow("u_goal", "a1", "t1")],
      messageByID: messages,
      locale: "en-US",
    })

    expect(labels.get(TimelineRow.key(partRow("u_goal", "a1", "t1")))?.label).toBe("Mar 6 00:05")
  })

  test("derives text from the previous non-text part of the same message", () => {
    const messages = map(
      user("u1", at(5, 9, 0)),
      assistant("a1", [reasoning(at(5, 9, 1)), text("answer")], { created: at(5, 9, 0) }),
    )

    const row = partRow("u1", "a1", "a1:text:0")

    const labels = timelineTimeLabels({ rows: [userRow("u1"), row], messageByID: messages, locale: "en-US" })

    expect(labels.get(TimelineRow.key(row))?.label).toBe("09:01")
  })

  test("falls back to the message start for text without an earlier part", () => {
    const messages = map(
      user("u1", at(5, 9, 0)),
      assistant("a1", [text("answer")], { created: at(5, 9, 10), firstToken: at(5, 9, 11) }),
    )

    const row = partRow("u1", "a1", "a1:text:0")

    const labels = timelineTimeLabels({ rows: [userRow("u1"), row], messageByID: messages, locale: "en-US" })

    expect(labels.get(TimelineRow.key(row))?.label).toBe("09:11")
  })

  test("uses a group's first agent content and skips shell refs", () => {
    const messages = map(
      user("u1", at(5, 9, 0)),
      assistant("a1", [tool("t1", at(5, 9, 20))], { created: at(5, 9, 0) }),
    )

    const row = contextRow("u1", "c1", [
      { messageID: "shell-1", partID: "shell-1" },
      { messageID: "a1", partID: "t1" },
    ])

    const labels = timelineTimeLabels({ rows: [userRow("u1"), row], messageByID: messages, locale: "en-US" })

    expect(labels.get(TimelineRow.key(row))?.label).toBe("09:20")
  })

  test("gives a notice-only group no label", () => {
    const messages = map(user("u1", at(5, 9, 0)))
    const row = contextRow("u1", "c1", [{ messageID: "shell-1", partID: "shell-1" }])

    const labels = timelineTimeLabels({ rows: [userRow("u1"), row], messageByID: messages, locale: "en-US" })

    expect(labels.size).toBe(0)
  })

  test("times a work report by when it arrived and leaves other notices untimed", () => {
    const report = {
      id: "msg_notice_done",
      type: "synthetic",
      text: "done",
      description: "Map the code",
      metadata: { source: "subagent", childID: "ses_child", agent: "explore", state: "completed" },
      time: { created: at(5, 9, 12) },
    } satisfies SessionMessageInfo

    const switched = {
      id: "msg_notice_switch",
      type: "agent-switched",
      agent: "explore",
      time: { created: at(5, 9, 20) },
    } satisfies SessionMessageInfo

    const messages = map(
      user("u1", at(5, 9, 0)),
      assistant("a1", [tool("t1", at(5, 9, 3))], { created: at(5, 9, 0) }),
      report,
      switched,
    )

    const reportRow = new TimelineRow.Notice({ userMessageID: "u1", messageID: "msg_notice_done" })
    const switchRow = new TimelineRow.Notice({ userMessageID: "u1", messageID: "msg_notice_switch" })

    const labels = timelineTimeLabels({
      rows: [userRow("u1"), partRow("u1", "a1", "t1"), reportRow, switchRow],
      messageByID: messages,
      locale: "en-US",
    })

    expect(labels.get(TimelineRow.key(reportRow))?.label).toBe("09:12")
    // A session notice is not work: it prints no time and does not consume the minute a later row should show.
    expect(labels.has(TimelineRow.key(switchRow))).toBe(false)
  })

  test("shows the first label of an assistant-only turn that has no opener message", () => {
    const messages = map(assistant("a1", [tool("t1", at(5, 9, 15))], { created: at(5, 9, 0) }))

    const row = partRow("a1", "a1", "t1")
    const labels = timelineTimeLabels({ rows: [row], messageByID: messages, locale: "en-US" })

    expect(labels.get(TimelineRow.key(row))?.label).toBe("09:15")
  })

  test("labels every thought row of a thoughts-only group by its part", () => {
    const messages = map(
      user("u1", at(5, 9, 0)),
      assistant("a1", [reasoning(at(5, 9, 5)), reasoning(at(5, 9, 6))], { created: at(5, 9, 0) }),
    )

    const row = contextRow("u1", "c1", [
      { messageID: "a1", partID: "a1:reasoning:0" },
      { messageID: "a1", partID: "a1:reasoning:1" },
    ])

    const labels = timelineTimeLabels({ rows: [userRow("u1"), row], messageByID: messages, locale: "en-US" })

    expect(labels.get("a1:reasoning:0")?.label).toBe("09:05")
    expect(labels.get("a1:reasoning:1")?.label).toBe("09:06")
    expect(labels.has(TimelineRow.key(row))).toBe(false)
  })

  test("omits a second thought row in the same minute", () => {
    const messages = map(
      user("u1", at(5, 9, 0)),
      assistant("a1", [reasoning(at(5, 9, 5)), reasoning(at(5, 9, 5, 30))], { created: at(5, 9, 0) }),
    )

    const row = contextRow("u1", "c1", [
      { messageID: "a1", partID: "a1:reasoning:0" },
      { messageID: "a1", partID: "a1:reasoning:1" },
    ])

    const labels = timelineTimeLabels({ rows: [userRow("u1"), row], messageByID: messages, locale: "en-US" })

    expect(labels.get("a1:reasoning:0")?.label).toBe("09:05")
    expect(labels.has("a1:reasoning:1")).toBe(false)
  })

  test("labels a live Thinking row; settling folds it into its group's start", () => {
    const messages = map(
      user("u1", at(5, 8, 55)),
      assistant("a1", [tool("t1", at(5, 9, 0)), reasoning(at(5, 9, 5))], { created: at(5, 9, 0) }),
    )

    const thinking = new TimelineRow.Thinking({ userMessageID: "u1", ref: { messageID: "a1", partID: "a1:reasoning:0" } })

    const live = timelineTimeLabels({
      rows: [userRow("u1"), partRow("u1", "a1", "t1"), thinking],
      messageByID: messages,
      locale: "en-US",
    })

    expect(live.get(TimelineRow.key(thinking))?.label).toBe("09:05")

    const settled = timelineTimeLabels({
      rows: [userRow("u1"), contextRow("u1", "c1", [{ messageID: "a1", partID: "t1" }])],
      messageByID: messages,
      locale: "en-US",
    })

    expect([...settled.values()].map((value) => value.label)).toEqual(["09:00"])
  })

  test("formats cross-date labels in Chinese", () => {
    const messages = map(
      user("u1", at(5, 9, 0)),
      assistant("a1", [tool("t1", at(6, 14, 32))], { created: at(6, 14, 0) }),
    )

    const row = partRow("u1", "a1", "t1")

    const labels = timelineTimeLabels({ rows: [userRow("u1"), row], messageByID: messages, locale: "zh-CN" })

    expect(labels.get(TimelineRow.key(row))?.label).toBe("3月6日 14:32")
  })
})
