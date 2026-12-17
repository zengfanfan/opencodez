import { Model } from "@opencode/schema/model"
import { Location } from "@opencode/schema/location"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api"
import { ServiceUnavailableError } from "../errors.js"
import { LocationQuery, locationQueryOpenApi } from "./location.js"

const ListQuery = Schema.Struct({
  ...LocationQuery.fields,
  types: Schema.optional(Schema.ArrayEnsure(Model.Type)).annotate({
    description: "Only list models of these types. Defaults to chat, the only type offered for sessions.",
  }),
  includeDisabled: Schema.optional(Schema.Boolean).annotate({
    description:
      "Also list models the user switched off in settings. Models the server cannot use at all are never listed, whatever this says.",
  }),
})

// Public state is independent of the filtered model list. Only an opaque generation
// may cross the wire, never a credential ID or a key derived from a secret.
const GoStatus = Schema.Struct({
  status: Schema.Literals(["disconnected", "checking", "confirmed", "stale", "unavailable", "unauthorized"]),
  generation: Schema.String,
  confirmedAt: Schema.optional(Schema.Number),
  storageError: Schema.optional(Schema.Boolean),
})

export const ModelGroup = HttpApiGroup.make("server.model")
  .add(
    HttpApiEndpoint.get("model.list", "/api/model", {
      query: ListQuery,
      success: Location.response(Schema.Array(Model.Info)),
      error: ServiceUnavailableError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "model.list",
          summary: "List models",
          description:
            "Retrieve the current snapshot of available models of the requested types, chat by default, ordered by release date within each type. The snapshot may precede initial plugin settlement.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("model.default", "/api/model/default", {
      query: LocationQuery,
      success: Location.response(Schema.UndefinedOr(Model.Info)),
      error: ServiceUnavailableError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "model.default",
          summary: "Get default model",
          description: "Retrieve the model used when a session has no explicit model selection.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("model.goStatus", "/api/experimental/model/go/status", {
      query: LocationQuery,
      success: Location.response(GoStatus),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.model.goStatus",
          summary: "Get OpenCode Go plan status",
          description:
            "Experimental: may change without compatibility guarantees. Read the current plan status even when no Go models are available. confirmedAt is in milliseconds since the Unix epoch.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("model.retryGo", "/api/experimental/model/go/retry", {
      query: LocationQuery,
      payload: Schema.Struct({ generation: Schema.String }),
      success: Location.response(GoStatus),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.model.retryGo",
          summary: "Retry the OpenCode Go plan refresh",
          description:
            "Experimental: may change without compatibility guarantees. Request a refresh for the observed generation. Stale requests return the current status without starting a refresh.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.patch("model.enablement", "/api/experimental/model/enablement", {
      query: LocationQuery,
      payload: Schema.Struct({ changes: Schema.Array(Schema.Struct({ key: Schema.String, disabled: Schema.Boolean })) }),
      success: HttpApiSchema.NoContent,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.model.enablement",
          summary: "Update model switches",
          description:
            "Experimental: may change without compatibility guarantees. Apply changes to the listed `providerID:modelID` keys across this server, preserving the switches for all other models. The configuration file is not edited.",
        }),
      ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "model",
      description: "Experimental model routes.",
    }),
  )
