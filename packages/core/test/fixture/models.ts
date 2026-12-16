import { Effect, Layer } from "effect"
import { Model } from "@opencode/core/model"
import { Provider } from "@opencode/core/provider"
import { ModelsDev } from "@opencode/core/models-dev"

// Core is env-free, so the default ModelsDev node refreshes from models.dev
// unless the graph says otherwise. Real-Location fixtures opt out here; the
// test harness refuses any request that slips past.
export const offlineModels = ModelsDev.node.replace(ModelsDev.configured({ fetch: false }))

// A mocked runner does not register its models in the chat catalog used by session creation.
export const testModel = (id: string) => Model.Info.default(Provider.ID.make("test"), Model.ID.make(id))
export const runnerCatalog = (...ids: string[]) =>
  Model.node.replace(
    Model.node.mapLayer((base) =>
      Layer.effect(
        Model.Service,
        Effect.map(Model.Service, (catalog) => ({
          ...catalog,
          available: () => Effect.succeed(ids.map(testModel)),
        })),
      ).pipe(Layer.provide(base)),
    ),
  )
