import { describe, expect, test } from "bun:test"
import { formatUserMessage } from "./user-message-format"

describe("formatUserMessage", () => {
  test("keeps plain text and whitespace while marking existing bare links", () => {
    expect(formatUserMessage("  一行\r\nnext **with stars** https://example.com/a.\r\n", [])).toEqual([
      { type: "text", text: "  一行\r\nnext **with stars** " },
      { type: "link", text: "https://example.com/a", href: "https://example.com/a" },
      { type: "text", text: ".\r\n" },
    ])
  })

  test("preserves UTF-16 offsets outside code and treats URLs and references inside code as source", () => {
    const text =
      "🙂 @file **`@agent https://example.com`**\r\n```ts\r\n  @file\r\n    https://example.com\r\n```\r\n@agent"

    const size = "@agent".length
    const file = text.indexOf("@file")
    const agent = text.indexOf("@agent")
    const lastAgent = text.lastIndexOf("@agent")
    expect(
      formatUserMessage(text, [
        { start: lastAgent, end: lastAgent + size, type: "agent" },
        { start: file, end: file + "@file".length, type: "file" },
        { start: agent, end: agent + size, type: "agent" },
      ]),
    ).toEqual([
      { type: "text", text: "🙂 " },
      { type: "file", text: "@file" },
      { type: "text", text: " **" },
      { type: "inline-code", text: "@agent https://example.com" },
      { type: "text", text: "**\r\n" },
      { type: "code", text: "  @file\n    https://example.com", language: "ts" },
      { type: "agent", text: "@agent" },
    ])
  })

  test("handles inline code containing a backtick and fences containing shorter fences", () => {
    const text = "`` `value` ``\r\n\r\n````md\r\n```\r\ncode\r\n```\r\n````\r\n\r\nend"
    expect(formatUserMessage(text, [])).toEqual([
      { type: "inline-code", text: "`value`" },
      { type: "text", text: "\r\n\r\n" },
      { type: "code", text: "```\ncode\n```", language: "md" },
      { type: "text", text: "\r\nend" },
    ])
  })

  test("normalizes code-span newlines and leaves unmatched inline delimiters in the original text", () => {
    expect(formatUserMessage("`` first\r\nsecond ``; unmatched `", [])).toEqual([
      { type: "inline-code", text: "first second" },
      { type: "text", text: "; unmatched `" },
    ])
  })

  test("keeps named link labels and destinations distinct after resolving escapes", () => {
    expect(formatUserMessage("See [**A &amp; B**](https://example.com/a\\(b\\)?x=1&amp;y=2).", [])).toEqual([
      { type: "text", text: "See " },
      { type: "link", text: "A & B", href: "https://example.com/a(b)?x=1&y=2" },
      { type: "text", text: "." },
    ])
  })

  test("leaves unsupported link destinations, image syntax, and HTML attributes as literal text", () => {
    const unsafe = "[unsafe](javascript&#58;alert(1))"
    const relative = "[relative](/docs)"
    const image = "![image](https://example.com/a.png)"
    const html = '<img src="https://example.com/a.png">'
    expect(formatUserMessage([unsafe, relative, image, html].join("\n"), [])).toEqual([
      { type: "literal", text: unsafe },
      { type: "text", text: "\n" },
      { type: "literal", text: relative },
      { type: "text", text: "\n" },
      { type: "literal", text: image },
      { type: "text", text: "\n" },
      { type: "literal", text: html },
    ])
  })
})
