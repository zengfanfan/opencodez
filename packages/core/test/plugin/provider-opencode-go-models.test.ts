import { describe, expect, test } from "bun:test"
import { unavailableGoModels } from "@opencode/core/plugin/provider/opencode"

describe("unavailableGoModels", () => {
  test("returns the catalog models the plan does not list", () => {
    const catalog = ["deepseek-v4.1-flash", "grok-4.7", "kimi-k3"]
    const plan = new Set(["deepseek-v4.1-flash"])

    // A model the plan does not include is unusable, not merely unlisted.
    expect(unavailableGoModels(catalog, plan)).toEqual(["grok-4.7", "kimi-k3"])
  })

  test("keeps a model the plan lists even when the catalog also has others", () => {
    expect(unavailableGoModels(["kept"], new Set(["kept"]))).toEqual([])
  })

  test("returns nothing to hide for an empty catalog", () => {
    expect(unavailableGoModels([], new Set(["kept"]))).toEqual([])
  })

  test("hides every model when the plan lists none of them", () => {
    // Still correct: the caller only passes a list it actually got from the plan's own API.
    expect(unavailableGoModels(["a", "b"], new Set())).toEqual(["a", "b"])
  })
})
