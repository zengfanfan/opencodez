import { createMarkdownStream, parseInlines, type InlineNode } from "@opencode/patchmark"
import { Lexer, type Token } from "marked"
import { linkSegments } from "../components/link-segments"

export type UserMessageReference = { start: number; end: number; type: "file" | "agent" }

export type UserMessageSegment =
  | { type: "text" | "literal" | "file" | "agent" | "inline-code"; text: string }
  | { type: "code"; text: string; language?: string }
  | { type: "link"; text: string; href: string }
  | { type: "strong" | "em"; children: UserMessageSegment[] }

export function formatUserMessage(text: string, references: readonly UserMessageReference[]): UserMessageSegment[] {
  const result: UserMessageSegment[] = []
  const mentions = references.toSorted((a, b) => a.start - b.start)
  let cursor = 0
  let referenceIndex = 0

  function appendText(end: number, output: UserMessageSegment[]) {
    for (const segment of linkSegments(text.slice(cursor, end))) {
      output.push(
        segment.href ? { type: "link", text: segment.text, href: segment.href } : { type: "text", text: segment.text },
      )
    }

    cursor = end
  }

  function appendPlain(end: number, output: UserMessageSegment[]) {
    while (referenceIndex < mentions.length) {
      const mention = mentions[referenceIndex]!

      if (mention.start >= end) break
      referenceIndex++

      // References retain their original UTF-16 offsets inside formatted text.
      if (mention.start < cursor || mention.end > end || mention.start >= mention.end) continue
      appendText(mention.start, output)
      output.push({ type: mention.type, text: text.slice(mention.start, mention.end) })
      cursor = mention.end
    }

    appendText(end, output)
  }

  function appendInline(end: number) {
    const start = cursor
    const source = text.slice(start, end)
    if (/[<`*_]/.test(source) || source.includes("](")) {
      // Inline formatting stays within its paragraph. Preserve the blank lines as typed.
      let offset = 0
      for (const blank of source.matchAll(/\r?\n[ \t]*\r?\n/g)) {
        appendTokens(Lexer.lexInline(source.slice(offset, blank.index), { gfm: false }), start + offset, result)
        offset = blank.index + blank[0].length
      }
      appendTokens(Lexer.lexInline(source.slice(offset), { gfm: false }), start + offset, result)
    }

    appendPlain(end, result)
  }

  function appendTokens(tokens: readonly Token[], sourceStart: number, output: UserMessageSegment[]) {
    let offset = sourceStart
    for (const token of tokens) {
      const start = offset
      offset += token.raw.length

      if ((token.type === "strong" || token.type === "em") && token.tokens) {
        appendPlain(start, output)
        const delimiter = token.type === "strong" ? 2 : 1
        const children: UserMessageSegment[] = []
        cursor = start + delimiter
        appendTokens(token.tokens, cursor, children)
        appendPlain(offset - delimiter, children)
        output.push({ type: token.type, children })
        cursor = offset
        continue
      }

      const segment = inlineSegment(token)
      if (!segment) continue

      appendPlain(start, output)
      output.push(segment)
      cursor = offset
    }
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

function inlineSegment(token: Token): UserMessageSegment | undefined {
  if (token.type === "codespan") {
    // Marked's standalone inline lexer leaves CR in code spans. Parse those spans with normalized line endings.
    const normalized = token.raw.includes("\r") ? parseInlines(token.raw.replace(/\r\n?/g, "\n"))[0] : undefined
    return { type: "inline-code", text: normalized?.type === "code" ? normalized.text : token.text }
  }
  if (token.type === "link" && token.raw.startsWith("[")) return namedLink(token.raw)
  if (token.type === "image" || token.type === "html") return { type: "literal", text: token.raw }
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
