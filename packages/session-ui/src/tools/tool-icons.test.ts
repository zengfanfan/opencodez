import { expect, test } from "bun:test"
import { searchIcon, toolIcons } from "./tool-icons"

test("grouped searches use the same icons as standalone calls", () => {
  for (const name of ["glob", "grep", "list"] as const) {
    expect(searchIcon(name)).toBe(toolIcons[name])
  }
})

test("different tool actions and outcomes remain visually distinct", () => {
  const icons = Object.values(toolIcons)

  expect(new Set(icons).size).toBe(icons.length)
})
