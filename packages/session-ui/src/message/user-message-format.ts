import { createMarkdownStream, parseInlines, type InlineNode, type MarkdownBlock } from "@opencode/patchmark"
import { Lexer, type Token } from "marked"
import { linkSegments } from "../components/link-segments"

export type UserMessageReference = { start: number; end: number; type: "file" | "agent" }

export type UserMessageSegment =
  | { type: "text" | "literal" | "file" | "agent" | "inline-code"; text: string }
  | { type: "code"; text: string; language?: string }
  | { type: "link"; text: string; href: string }
  | { type: "strong" | "em"; children: UserMessageSegment[] }
  | { type: "quote"; children: UserMessageSegment[] }
  | { type: "list"; ordered: boolean; start?: number; items: UserMessageSegment[][] }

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

  // Other block syntax and whitespace retain their original source.
  if (/```|~~~|^ {0,3}(?:>|(?:[-+*]|\d{1,9}[.)])(?:[ \t]|\r?$))/m.test(text)) {
    const blocks = createMarkdownStream({ gfm: false, math: false, heal: false, renderHtml: false }).update(text, {
      streaming: false,
    }).blocks

    for (const block of blocks) {
      const segment = blockSegment(block, mentions)

      if (!segment) continue
      appendInline(block.start)
      result.push(segment)
      cursor = block.end
    }
  }

  appendInline(text.length)

  return result
}

type SourceLine = { text: string; ending: string; start: number }

function blockSegment(
  block: MarkdownBlock,
  references: readonly UserMessageReference[],
): UserMessageSegment | undefined {
  const kind = block.kind

  if (kind.type === "mermaid" || (kind.type === "code" && kind.fence)) {
    return { type: "code", text: kind.source, language: kind.type === "mermaid" ? "mermaid" : kind.language }
  }

  if (kind.type !== "list" && kind.type !== "blockquote") return

  const lines = sourceLines(block)
  const containedReferences = references.filter((ref) => ref.start >= block.start && ref.end <= block.end)

  if (kind.type === "blockquote") {
    const content = lines.map((line) => {
      const marker = /^ {0,3}>/.exec(line.text)?.[0].length

      // A lazy continuation is already content and does not have a quote marker to remove.
      if (!marker) return line.text

      if (line.text[marker] === " ") return line.text.slice(marker + 1)

      if (line.text[marker] !== "\t") return line.text.slice(marker)

      return " ".repeat(3 - (marker % 4)) + line.text.slice(marker + 1)
    })

    return { type: "quote", children: formatContainer(lines, content, containedReferences) }
  }

  const normalized = lines.map((line) => line.text + (line.ending ? "\n" : "")).join("")
  const token = Lexer.lex(normalized, { gfm: false })[0]

  // Marked supplies each item's original and de-indented lines. Patchmark owns the enclosing range.
  if (token?.type !== "list" || token.items.length !== kind.items.length) return

  const items: UserMessageSegment[][] = []
  let lineOffset = 0

  for (const item of token.items) {
    const itemLineCount = item.raw.split("\n").length - Number(item.raw.endsWith("\n"))
    const itemLines = lines.slice(lineOffset, lineOffset + itemLineCount)
    const raw = itemLines.map((line) => line.text + (line.ending ? "\n" : "")).join("")
    const content = item.text.split("\n")

    // Marked trims the last item's trailing whitespace, including the padding of an empty marker.
    if (raw.trimEnd() !== item.raw.trimEnd() || content.length > itemLines.length) return
    items.push(formatContainer(itemLines, content, containedReferences))
    lineOffset += itemLineCount
  }

  return { type: "list", ordered: kind.ordered, start: kind.start, items }
}

function sourceLines(block: MarkdownBlock): SourceLine[] {
  return Array.from(block.raw.matchAll(/([^\r\n]*)(\r\n|\r|\n|$)/g)).flatMap((line) => {
    if (!line[0]) return []

    return [{ text: line[1]!, ending: line[2]!, start: block.start + line.index }]
  })
}

function formatContainer(
  lines: readonly SourceLine[],
  content: readonly string[],
  references: readonly UserMessageReference[],
) {
  const mapped: UserMessageReference[] = []
  let referenceIndex = 0
  let length = 0

  const text = content
    .map((value, index) => {
      const line = lines[index]!
      const end = line.start + line.text.length
      let first = referenceIndex

      while (referenceIndex < references.length && references[referenceIndex]!.start < end) referenceIndex++

      while (first < referenceIndex && references[first]!.start < line.start) first++

      if (first < referenceIndex) {
        // Container prefixes can expand part of a tab. Only the unchanged suffix maps to the original.
        let tail = 0

        while (tail < line.text.length && tail < value.length && line.text.at(-tail - 1) === value.at(-tail - 1)) tail++
        const start = end - tail
        const offset = length + value.length - tail - start

        for (const reference of references.slice(first, referenceIndex)) {
          if (reference.start >= start && reference.end <= end) {
            mapped.push({ ...reference, start: reference.start + offset, end: reference.end + offset })
          }
        }
      }

      const projected = value + (index + 1 < content.length ? line.ending : "")
      length += projected.length

      return projected
    })
    .join("")

  return formatUserMessage(text, mapped)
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
