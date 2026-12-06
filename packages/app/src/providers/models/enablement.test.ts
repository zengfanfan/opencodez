import { describe, expect, test } from "bun:test"
import { modelKey, settledChoices, type Choice } from "./enablement"

const model = (id: string, disabled: boolean) => ({ providerID: "openai", id, disabled })

const choice = (disabled: boolean, seen: unknown): Choice => ({ disabled, seen })

describe("settledChoices", () => {
  test("keeps a choice until a list that already knows it agrees", () => {
    // The file said enabled; the user switched it off and the switch must stay off while the reload is in flight.
    const rows = [model("gpt", false)]
    const choices = new Map([[modelKey(rows[0]), choice(true, undefined)]])

    expect(settledChoices(rows, choices)).toEqual([])
  })

  test("spends the choice once a newer list shows the chosen value", () => {
    const rows = [model("gpt", true)]
    const choices = new Map([[modelKey(rows[0]), choice(true, undefined)]])

    expect(settledChoices(rows, choices)).toEqual([modelKey(rows[0])])
  })

  test("ignores an older list that happens to match the choice", () => {
    // A second rapid click on a list still showing the first choice must not be confirmed by that same list.
    const rows = [model("gpt", true)]
    const choices = new Map([[modelKey(rows[0]), choice(true, rows)]])

    expect(settledChoices(rows, choices)).toEqual([])
  })

  test("spends a choice for a model the list no longer offers", () => {
    const rows: ReturnType<typeof model>[] = []
    const choices = new Map([["openai:gone", choice(true, undefined)]])

    expect(settledChoices(rows, choices)).toEqual(["openai:gone"])
  })

  test("leaves choices for other models alone", () => {
    const rows = [model("gpt", true), model("o1", false)]
    const choices = new Map([
      [modelKey(rows[0]), choice(true, undefined)],
      [modelKey(rows[1]), choice(true, undefined)],
    ])

    expect(settledChoices(rows, choices)).toEqual([modelKey(rows[0])])
  })
})
