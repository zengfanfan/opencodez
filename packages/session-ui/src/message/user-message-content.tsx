import type { PromptAgentAttachment, PromptAttachment } from "@opencode/client/promise"
import { createEffect, createMemo, For, onCleanup } from "solid-js"
import { MarkdownCodeBlock } from "../components/markdown"
import { sessionReferenceText, setupSessionLinks } from "../components/markdown-session-links"
import { useMarkdown } from "../context/markdown"
import { formatUserMessage } from "./user-message-format"

export function UserMessageContent(props: {
  text: string
  files: PromptAttachment[]
  agents: PromptAgentAttachment[]
}) {
  const segments = createMemo(() =>
    formatUserMessage(props.text, [
      ...props.files.flatMap((file) => (file.mention ? [{ ...file.mention, type: "file" as const }] : [])),
      ...props.agents.flatMap((agent) => (agent.mention ? [{ ...agent.mention, type: "agent" as const }] : [])),
    ]),
  )

  return (
    <For each={segments()}>
      {(segment) => {
        switch (segment.type) {
          case "code":
            return <MarkdownCodeBlock text={segment.text} language={segment.language} />
          case "inline-code":
            return <code data-slot="user-message-inline-code">{segment.text}</code>
          case "link":
            return (
              <a data-slot="user-message-link" href={segment.href} target="_blank" rel="noopener noreferrer">
                {segment.text}
              </a>
            )
          case "file":
          case "agent":
            return (
              <span data-highlight={segment.type}>
                {segment.text.startsWith("@") ? (
                  <>
                    <span data-slot="user-message-mention-prefix">@</span>
                    {segment.text.slice(1)}
                  </>
                ) : (
                  <SessionReferenceText text={segment.text} />
                )}
              </span>
            )
          case "literal":
            return segment.text
          case "text":
            return <SessionReferenceText text={segment.text} />
        }
      }}
    </For>
  )
}

function SessionReferenceText(props: { text: string }) {
  const markdown = useMarkdown()
  const root = document.createElement("span")
  createEffect(() => root.replaceChildren(sessionReferenceText(props.text, (id) => markdown?.sessionTitle?.(id))))
  onCleanup(
    setupSessionLinks(
      root,
      () => markdown?.openSession,
      () => markdown?.sessionMenu,
    ),
  )

  return root
}
