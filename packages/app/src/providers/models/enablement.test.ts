import { describe, expect, test } from "bun:test"
import { settledChoices, type Choice } from "./enablement"

describe("settledChoices", () => {
  test("keeps a choice until the server accepts it", () => {
    const choices = new Map<string, Choice>([["openai:gpt", { disabled: true }]])
    expect(settledChoices(10, choices)).toEqual([])
  })

  test("keeps a choice when an earlier request returns after the write", () => {
    const choices = new Map<string, Choice>([["openai:gpt", { disabled: false, after: 3 }]])
    expect(settledChoices(3, choices)).toEqual([])
  })

  test("trusts a fresh list for confirmed writes and keeps later pending choices", () => {
    const choices = new Map<string, Choice>([
      ["openai:gpt", { disabled: true, after: 3 }],
      ["openai:o1", { disabled: false }],
    ])

    expect(settledChoices(4, choices)).toEqual(["openai:gpt"])
  })
})
