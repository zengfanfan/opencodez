import { createMarkdownStream, parseInlines, type InlineNode } from "@opencode/patchmark"
import { Lexer, type Token } from "marked"
import { linkSegments } from "../components/link-segments"

export type UserMessageReference = { start: number; end: number; type: "file" | "agent" }

export type UserMessageSegment =
  | { type: "text" | "literal" | "file" | "agent" | "inline-code"; text: string }
  | { type: "code"; text: string; language?: string }
  | { type: "link"; text: string; href: string }

export function formatUserMessage(text: string, references: readonly UserMessageReference[]): UserMessageSegment[] {
  const result: UserMessageSegment[] = []
  const mentions = references.toSorted((a, b) => a.start - b.start)
  let cursor = 0
  let referenceIndex = 0

  function appendText(end: number) {
    for (const segment of linkSegments(text.slice(cursor, end))) {
      result.push(
        segment.href ? { type: "link", text: segment.text, href: segment.href } : { type: "text", text: segment.text },
      )
    }

    cursor = end
  }

  function appendPlain(end: number) {
    while (referenceIndex < mentions.length) {
      const mention = mentions[referenceIndex]!

      if (mention.start >= end) break
      referenceIndex++

      // References use original UTF-16 offsets. Markup owns any range it consumes.
      if (mention.start < cursor || mention.end > end || mention.start >= mention.end) continue
      appendText(mention.start)
      result.push({ type: mention.type, text: text.slice(mention.start, mention.end) })
      cursor = mention.end
    }

    appendText(end)
  }

  function appendInline(end: number) {
    const source = text.slice(cursor, end)

    if (/[<`]/.test(source) || source.includes("](")) {
      visitInline(Lexer.lexInline(source, { gfm: false }), cursor, (segment, start, end) => {
        appendPlain(start)
        result.push(segment)
        cursor = end
      })
    }

    appendPlain(end)
  }

  // Only fences are rendered as blocks. Everything outside them retains its original whitespace and offsets.
  if (/```|~~~/.test(text)) {
    const blocks = createMarkdownStream({ gfm: false, math: false, heal: false, renderHtml: false }).update(text, {
      streaming: false,
    }).blocks

    for (const block of blocks) {
      const kind = block.kind

      if (kind.type !== "mermaid" && (kind.type !== "code" || !kind.fence)) continue
      appendInline(block.start)
      result.push({ type: "code", text: kind.source, language: kind.type === "mermaid" ? "mermaid" : kind.language })
      cursor = block.end
    }
  }

  appendInline(text.length)

  return result
}

function visitInline(
  tokens: readonly Token[],
  start: number,
  emit: (segment: UserMessageSegment, start: number, end: number) => void,
) {
  for (const token of tokens) {
    const end = start + token.raw.length

    if (token.type === "codespan") {
      // Marked's standalone inline lexer leaves CR in code spans. Parse those spans with normalized line endings.
      const normalized = token.raw.includes("\r") ? parseInlines(token.raw.replace(/\r\n?/g, "\n"))[0] : undefined
      emit({ type: "inline-code", text: normalized?.type === "code" ? normalized.text : token.text }, start, end)
    } else if (token.type === "link" && token.raw.startsWith("[")) {
      emit(namedLink(token.raw), start, end)
    } else if (token.type === "image" || token.type === "html") {
      emit({ type: "literal", text: token.raw }, start, end)
    } else if ((token.type === "strong" || token.type === "em") && token.tokens) {
      // Keep the emphasis delimiters as typed while still picking up supported syntax inside them.
      visitInline(token.tokens, start + (token.raw.length - token.text.length) / 2, emit)
    }

    start = end
  }
}

function namedLink(raw: string): UserMessageSegment {
  // Decode Markdown escapes and entities before checking the destination and rendering the plain-text label.
  const link = parseInlines(raw, { gfm: false, math: false })[0]

  if (link?.type !== "link" || !/^https?:\/\//i.test(link.href) || !URL.canParse(link.href)) {
    return { type: "literal", text: raw }
  }

  return { type: "link", text: inlineLabel(link.children), href: link.href }
}

function inlineLabel(nodes: readonly InlineNode[]): string {
  return nodes
    .map((node) => {
      if ("text" in node) return node.text

      if ("children" in node && node.children) return inlineLabel(node.children)

      if (node.type === "image") return node.alt

      if (node.type === "html_inline") return node.raw

      return "\n"
    })
    .join("")
}
