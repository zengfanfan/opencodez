import { describe, expect, test } from "bun:test"
import { formatMetaText, formatTokensPerSecond } from "./message-meta"

describe("formatMetaText", () => {
  const model = { label: "Claude Sonnet 4", model: true, provider: "Anthropic", variant: "Balanced" } as const

  test("keeps user details together and puts reply model and effort below the summary", () => {
    const items = [{ label: "Plan" }, model]
    expect(formatMetaText(items, "user")).toBe("Plan · Anthropic / Claude Sonnet 4 Balanced")
    expect(formatMetaText(items, "reply")).toBe("Plan\nAnthropic / Claude Sonnet 4 Balanced")
    expect(formatMetaText([...items, { label: "4s" }], "reply", "60.0 tok/s")).toBe(
      "Plan · 4s · 60.0 tok/s\nAnthropic / Claude Sonnet 4 Balanced",
    )
  })

  test("omits empty lines and separators when the provider or agent is unknown", () => {
    expect(formatMetaText([{ label: "model-id", model: true }], "user")).toBe("model-id")
    expect(formatMetaText([{ label: "4s" }], "reply")).toBe("4s")
  })

  test("ignores speed when there is no meta", () => {
    expect(formatMetaText([], "reply", "60.0 tok/s")).toBe("")
  })
})

describe("formatTokensPerSecond", () => {
  test("keeps one decimal only below ten when the first decimal survives rounding", () => {
    expect(formatTokensPerSecond(9.44, "en-US")).toBe("9.4")
    expect(formatTokensPerSecond(9.04, "en-US")).toBe("9")
    expect(formatTokensPerSecond(9.96, "en-US")).toBe("10")
    expect(formatTokensPerSecond(10.4, "en-US")).toBe("10")
    expect(formatTokensPerSecond(0.06, "en-US")).toBe("0.1")
    expect(formatTokensPerSecond(0.04, "en-US")).toBe("0")
    expect(formatTokensPerSecond(60, "en-US")).toBe("60")
  })
})
