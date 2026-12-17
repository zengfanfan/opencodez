import { Model } from "@opencode/core/model"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"
import { awaitPlugins, response } from "../location"

export const ModelHandler = HttpApiBuilder.group(Api, "server.model", (handlers) =>
  Effect.gen(function* () {
    return handlers
      .handle(
        "model.list",
        Effect.fn(function* (ctx) {
          yield* awaitPlugins
          const models = yield* Model.Service
          return yield* response(models.available(ctx.query.types, ctx.query.includeDisabled ?? false))
        }),
      )
      .handle(
        "model.default",
        Effect.fn(function* () {
          yield* awaitPlugins
          const models = yield* Model.Service
          return yield* response(models.default())
        }),
      )
      .handle(
        "model.goStatus",
        Effect.fn(function* () {
          const models = yield* Model.Service
          return yield* response(models.goStatus())
        }),
      )
      .handle(
        "model.retryGo",
        Effect.fn(function* (ctx) {
          // The service checks the generation against the active account before starting work.
          const models = yield* Model.Service
          return yield* response(models.retryGo(ctx.payload.generation))
        }),
      )
      .handle(
        "model.enablement",
        Effect.fn(function* (ctx) {
          const models = yield* Model.Service
          yield* models.setEnablement(ctx.payload.changes)
        }),
      )
  }),
)
