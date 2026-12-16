import { Effect } from "effect"
import { Plugin } from "../plugin/service.js"
import { Instance } from "../instance/service.js"
import { Model } from "../model.js"
import { ModelResolver } from "../model-resolver.js"
import { InvalidModelError } from "./error.js"
import type { SessionSchema } from "./schema.js"

// Use the same chat catalog as the picker. Resolving credentials or loading a provider belongs to execution.
export const validateModel = Effect.fn("Session.validateModel")(function* (
  instances: Instance.Interface,
  session: SessionSchema.Info,
  ref: Model.Ref,
) {
  const caller = yield* Instance.PluginCaller
  const models = yield* Effect.gen(function* () {
    // Cold instances register models asynchronously. A plugin cannot wait for its own activation.
    const catalog = yield* Model.Service
    if (caller?.models !== catalog) yield* Plugin.awaitActivation
    return yield* catalog.available()
  }).pipe(
    instances.provide(session),
    Effect.mapError(() => new InvalidModelError({ reason: "catalog", message: "Session model catalog unavailable" })),
  )
  const selected = models.find((model) => model.providerID === ref.providerID && model.id === ref.id)
  if (!selected)
    return yield* new InvalidModelError({ reason: "model", message: `Model unavailable: ${ref.providerID}/${ref.id}` })
  yield* ModelResolver.withVariant(selected, ref.variant).pipe(
    Effect.mapError((error) => new InvalidModelError({ reason: "variant", message: error.message })),
  )
})
