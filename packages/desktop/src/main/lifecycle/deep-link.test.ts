import { describe, expect, test } from "bun:test"
import { consoleReturnWindow, incomingLinks } from "./deep-link"

test("each product handles only its own external links", () => {
  const args = ["opencode://open", "OpenCodeZ://open?a=1", "--opencodez://open", "opencodez2://open"]
  expect(incomingLinks(args, "opencodez")).toEqual(["opencode://open?a=1"])
  expect(incomingLinks(args, "opencode")).toEqual(["opencode://open"])
})

describe("Console return deep links", () => {
  test("reads the originating Desktop window", () => {
    expect(consoleReturnWindow("opencode://console/authorized?window=window-a")).toBe("window-a")
    expect(consoleReturnWindow("opencode://console/authorized?window=window%20b")).toBe("window b")
  })

  test("rejects unrelated and malformed links", () => {
    expect(consoleReturnWindow("opencode://console/other?window=window-a")).toBeUndefined()
    expect(consoleReturnWindow("opencode://other/authorized?window=window-a")).toBeUndefined()
    expect(consoleReturnWindow("https://console/authorized?window=window-a")).toBeUndefined()
    expect(consoleReturnWindow("not a url")).toBeUndefined()
    expect(consoleReturnWindow("opencode://console/authorized")).toBeUndefined()
  })
})
