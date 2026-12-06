import type { SessionMessageAssistant, SessionMessageInfo } from "@opencode/client/promise"
import { Predicate } from "effect"
import { createComputed, createMemo, untrack } from "solid-js"
import { createStore, produce } from "solid-js/store"
import { Timeline, TimelineRow, type PartGroup } from "./projection"
import { clockFormat, dateFormat, sameDay, type TimelineTimeLabel } from "./time-label"

type Content = SessionMessageAssistant["content"][number]

function firstContent(message: SessionMessageInfo | undefined, partID: string): Content | undefined {
  return Timeline.resolveContent(message, partID)
}

/**
 * The moment a part started. A tool records it, a thought records it, and text has none: text starts when the last
 * non-text part before it in the same message finished, else when the message first produced a token.
 */
function startedAt(message: SessionMessageAssistant, content: Content, partID: string) {
  if (content.type === "tool") return content.time.created

  if (content.type === "reasoning") return content.time?.created ?? message.time.firstToken ?? message.time.created

  const entries = Timeline.contentEntries(message)
  const index = entries.findIndex((entry) => entry.id === partID)

  for (let position = index - 1; position >= 0; position--) {
    const previous = entries[position]!.content

    if (previous.type === "text") continue

    return previous.time?.completed ?? previous.time?.created ?? message.time.firstToken ?? message.time.created
  }

  return message.time.firstToken ?? message.time.created
}

function contentStart(messageByID: ReadonlyMap<string, SessionMessageInfo>, messageID: string, partID: string) {
  const message = messageByID.get(messageID)

  // A subagent or shell reports back with a message of its own; the report's arrival is when that work ended.
  if (message?.type === "synthetic") {
    const source = message.metadata?.source

    return source === "subagent" || source === "shell" ? message.time.created : undefined
  }

  if (message?.type !== "assistant") return

  const content = firstContent(message, partID)

  if (!content) return

  return startedAt(message, content, partID)
}

/** The first ref in a group that resolves to agent content, skipping the shell and notice refs. */
function groupStart(group: Exclude<PartGroup, { type: "part" }>, messageByID: ReadonlyMap<string, SessionMessageInfo>) {
  for (const ref of group.refs) {
    const at = contentStart(messageByID, ref.messageID, ref.partID)

    if (at !== undefined) return at
  }
}

function groupRefs(group: PartGroup) {
  return group.type === "part" ? [group.ref] : group.refs
}

/** Whether every ref in a context group is a thought, which the next timeline draws as one row per thought. */
function thoughtsOnly(group: PartGroup, messageByID: ReadonlyMap<string, SessionMessageInfo>) {
  if (group.type !== "context" || group.refs.length === 0) return false

  return group.refs.every((ref) => {
    const message = messageByID.get(ref.messageID)

    return message?.type === "assistant" && firstContent(message, ref.partID)?.type === "reasoning"
  })
}

/**
 * One label per visible row, in reading order. Within a turn a label drops its date while the day stays the same, and
 * is left out when it repeats the previous label. The first segment also drops its label when it lands in the same
 * minute as the turn opener, because the opener's own footer already printed that minute. The line itself is the row's
 * first line.
 *
 * Keys are `TimelineRow.key` for every row. A thoughts-only group has no header and draws one row per thought, so it
 * emits one label per thought part under that part ID instead of under the row key.
 */
export function timelineTimeLabels(input: {
  rows: readonly TimelineRow.TimelineRow[]
  messageByID: ReadonlyMap<string, SessionMessageInfo>
  locale: string
}) {
  const labels = new Map<string, TimelineTimeLabel>()
  const clock = clockFormat(input.locale)
  const date = dateFormat(input.locale)
  let turn: string | undefined
  let previousAt: number | undefined
  let last: string | undefined

  const show = (key: string, at: number) => {
    const label =
      previousAt !== undefined && sameDay(at, previousAt) ? clock.format(at) : `${date.format(at)} ${clock.format(at)}`

    if (label !== last) labels.set(key, { at, label })

    previousAt = at
    last = label
  }

  for (const row of input.rows) {
    if (row.userMessageID !== turn) {
      turn = row.userMessageID
      const opener = input.messageByID.get(row.userMessageID)

      previousAt = opener?.time.created
      // The opener's footer already shows its minute, so a segment starting in that same minute adds nothing.
      last = opener ? clock.format(opener.time.created) : undefined
    }

    if (Predicate.isTagged(row, "UserMessage")) continue

    // A notice reports finished work; its label is the moment that report arrived.
    if (Predicate.isTagged(row, "Notice")) {
      const message = input.messageByID.get(row.messageID)
      const source = message?.type === "synthetic" ? message.metadata?.source : undefined

      // Only work reports carry a finish moment. Session notices (a model switch, updated instructions) do not, and
      // giving them a label would also let them consume the minute the next real segment should print.
      if (message && (source === "subagent" || source === "shell")) show(TimelineRow.key(row), message.time.created)

      continue
    }

    if (Predicate.isTagged(row, "Thinking")) {
      const at = contentStart(input.messageByID, row.ref.messageID, row.ref.partID)

      if (at !== undefined) show(TimelineRow.key(row), at)

      continue
    }

    if (!Predicate.isTagged(row, "AssistantPart")) continue

    if (thoughtsOnly(row.group, input.messageByID)) {
      for (const ref of groupRefs(row.group)) {
        const at = contentStart(input.messageByID, ref.messageID, ref.partID)

        if (at !== undefined) show(ref.partID, at)
      }

      continue
    }

    const start =
      row.group.type === "part"
        ? contentStart(input.messageByID, row.group.ref.messageID, row.group.ref.partID)
        : groupStart(row.group, input.messageByID)

    if (start !== undefined) show(TimelineRow.key(row), start)
  }

  return labels
}

function sameMessageMap(
  previous: ReadonlyMap<string, SessionMessageInfo> | undefined,
  next: ReadonlyMap<string, SessionMessageInfo>,
) {
  if (!previous) return false

  if (previous.size !== next.size) return false

  for (const [id, message] of next) if (previous.get(id) !== message) return false

  return true
}

/**
 * Keeps the labels in a store keyed by row, writing only what changed. A row reads its own key, so one row's time
 * changing never re-renders the rest; the message map itself is compared by identity so text deltas do not rebuild it.
 */
export function createTimelineTimeLabels(input: {
  rows: () => readonly TimelineRow.TimelineRow[]
  messageByID: () => ReadonlyMap<string, SessionMessageInfo>
  locale: () => string
}) {
  // Streaming text mutates a message in place; only a replaced message changes this memo.
  const messages = createMemo(() => input.messageByID(), undefined, { equals: sameMessageMap })

  const labels = createMemo(() =>
    timelineTimeLabels({ rows: input.rows(), messageByID: messages(), locale: input.locale() }),
  )

  const [store, setStore] = createStore<Record<string, TimelineTimeLabel>>({})
  // The last map written, so this effect never reads the store it writes.
  let previous = new Map<string, TimelineTimeLabel>()

  createComputed(() => {
    const next = labels()
    const before = untrack(() => previous)
    const stale = [...before.keys()].filter((key) => !next.has(key))

    if (stale.length > 0)
      setStore(
        produce((draft) => {
          for (const key of stale) delete draft[key]
        }),
      )

    for (const [key, value] of next) {
      const old = before.get(key)

      if (old && old.at === value.at && old.label === value.label) continue

      setStore(key, value)
    }

    previous = next
  })

  return {
    label: (key: string) => store[key],
    partLabel: (partID: string) => store[partID],
  }
}
