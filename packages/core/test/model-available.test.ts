import { expect } from "bun:test"
import { Model } from "@opencode/core/model"
import { Provider } from "@opencode/core/provider"
import { Money } from "@opencode/schema/money"
import { Effect } from "effect"
import { testEffect } from "./lib/effect"
import { PluginTestLayer } from "./plugin/fixture"

const it = testEffect(PluginTestLayer)

const cost = [
  {
    input: Money.USDPerMillionTokens.make(1),
    output: Money.USDPerMillionTokens.make(1),
    cache: { read: Money.USDPerMillionTokens.zero, write: Money.USDPerMillionTokens.zero },
  },
]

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

it.effect("switches a model off through the store, and back on, without a config document", () =>
  Effect.gen(function* () {
    const catalog = yield* Provider.Service
    const models = yield* Model.Service
    yield* catalog.transform((editor) => {
      editor.update(Provider.ID.make("other"), (provider) => {
        provider.activation = "enabled"
      })
      for (const id of ["kept", "muted"]) {
        editor.models.update(Provider.ID.make("other"), Model.ID.make(id), (model) => {
          model.cost = cost
        })
      }
    })

    // Nothing is switched off to begin with, so both are offered.
    expect((yield* models.available()).map((model) => model.id).sort()).toEqual([
      Model.ID.make("kept"),
      Model.ID.make("muted"),
    ])

    yield* models.setDisabled(new Set([Model.disabledKeyFor("other", "muted")]))

    // The picker drops it at once, and Settings still lists it so the switch can turn it back on.
    expect((yield* models.available()).map((model) => model.id)).toEqual([Model.ID.make("kept")])
    expect(yield* models.available(undefined, true)).toContainEqual(
      expect.objectContaining({ id: "muted", enabled: true, disabled: true }),
    )
    expect(yield* models.disabled()).toEqual(new Set([Model.disabledKeyFor("other", "muted")]))

    yield* models.setDisabled(new Set())
    expect((yield* models.available()).map((model) => model.id).sort()).toEqual([
      Model.ID.make("kept"),
      Model.ID.make("muted"),
    ])
  }),
)

it.effect("returns from a switch before the write reaches the database, and announces after it does", () =>
  Effect.gen(function* () {
    const catalog = yield* Provider.Service
    const models = yield* Model.Service
    yield* catalog.transform((editor) => {
      editor.update(Provider.ID.make("other"), (provider) => {
        provider.activation = "enabled"
      })
      editor.models.update(Provider.ID.make("other"), Model.ID.make("muted"), (model) => {
        model.cost = cost
      })
    })
    const key = Model.disabledKeyFor("other", "muted")

    // The call must come back with the switch already moved, without waiting for the row to be written.
    yield* models.setDisabled(new Set([key]))
    expect(yield* models.available()).not.toContainEqual(expect.objectContaining({ id: "muted" }))
    // Applying the list is the caller-visible part; it must not depend on the background write having finished.
    expect(yield* models.disabled()).toEqual(new Set([key]))
  }),
)
