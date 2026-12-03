import { expect } from "bun:test"
import { Model } from "@opencode/core/model"
import { Provider } from "@opencode/core/provider"
import { Effect } from "effect"
import { testEffect } from "./lib/effect"
import { PluginTestLayer } from "./plugin/fixture"

const it = testEffect(PluginTestLayer)

it.effect("lists the user's disabled models only when asked, and never ones the server cannot use", () =>
  Effect.gen(function* () {
    const catalog = yield* Provider.Service
    const models = yield* Model.Service
    yield* catalog.transform((editor) => {
      // The user switched this one off; the server can still use it, so Settings must list it to switch back on.
      editor.models.update(Provider.ID.make("other"), Model.ID.make("hidden"), (model) => {
        model.disabled = true
      })
      // No credentials: the server cannot use this one, so no switch could help and it is never listed.
      editor.models.update(Provider.ID.make("other"), Model.ID.make("unusable"), (model) => {
        model.enabled = false
      })
    })

    expect(yield* models.available()).not.toContainEqual(expect.objectContaining({ id: "hidden" }))
    expect(yield* models.available()).not.toContainEqual(expect.objectContaining({ id: "unusable" }))
    expect(yield* models.available(undefined, true)).toContainEqual(
      expect.objectContaining({ id: "hidden", enabled: true, disabled: true }),
    )
    expect(yield* models.available(undefined, true)).not.toContainEqual(expect.objectContaining({ id: "unusable" }))
  }),
)
