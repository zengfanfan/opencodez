import { describe, expect, test } from "bun:test"
import { linkLabelMatchesDestination, linkSegments } from "./link-segments"

describe("linkSegments", () => {
  test("marks URLs in shell output", () => {
    expect(linkSegments("Created https://github.com/anomalyco/opencode/pull/57302\n")).toEqual([
      { text: "Created " },
      {
        text: "https://github.com/anomalyco/opencode/pull/57302",
        href: "https://github.com/anomalyco/opencode/pull/57302",
      },
      { text: "\n" },
    ])
  })

  test("leaves trailing punctuation outside the link", () => {
    expect(linkSegments("(see https://example.com/a).")).toEqual([
      { text: "(see " },
      { text: "https://example.com/a", href: "https://example.com/a" },
      { text: ")." },
    ])
  })

  test("returns text without URLs as one run", () => {
    expect(linkSegments("no links here")).toEqual([{ text: "no links here" }])
    expect(linkSegments("")).toEqual([])
  })
})

describe("linkLabelMatchesDestination", () => {
  test.each([
    ["https://www.google.com", "https://www.google.com/", true],
    ["https://gemini.google.com", "https://gemini.google.com/", true],
    ["https://example.com:443", "https://example.com/", true],
    ["https://example.com/path", "https://example.com/path/", false],
    ["https://example.com/?a=1", "https://example.com/?a=2", false],
    ["https://example.com/#one", "https://example.com/#two", false],
    ["http://example.com", "https://example.com/", false],
    ["https://example.com", "https://other.example/", false],
    ["example.com", "https://example.com/", false],
  ])("compares %s to %s", (label, address, matches) => {
    expect(linkLabelMatchesDestination(label, address, new URL(address).href)).toBe(matches)
  })

  test("compares local paths literally when there is no browser URL", () => {
    expect(linkLabelMatchesDestination("src/app.ts", "src/app.ts")).toBe(true)
    expect(linkLabelMatchesDestination("app.ts", "src/app.ts")).toBe(false)
  })
})
