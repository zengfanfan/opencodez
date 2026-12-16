import type { FileSystem } from "@opencode/core/filesystem"
import { Bus } from "@opencode/core/bus"
import { Image } from "@opencode/core/image"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Model } from "@opencode/core/model"
import { Provider } from "@opencode/core/provider"
import type { LocationServices } from "@opencode/core/location-services"
import { Plugin } from "@opencode/core/plugin"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import { Skill } from "@opencode/core/skill"
import type { Location } from "@opencode/schema/location"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Effect, Layer, LayerMap } from "effect"

// A second directory exposes the same model without the project's configured variants.
const catalog = (ref: Location.Ref) =>
  Layer.mock(Model.Service, {
    available: () =>
      Effect.succeed([
        Model.Info.default(Provider.ID.make("provider"), Model.ID.make("model")),
        Model.Info.default(Provider.ID.anthropic, Model.ID.make("haiku")),
        Model.Info.make({
          ...Model.Info.default(Provider.ID.anthropic, Model.ID.make("sonnet")),
          variants:
            ref.directory === "/project" ? ["fast", "high"].map((id) => ({ id: Model.VariantID.make(id) })) : [],
        }),
      ]),
  })

// Plain-prompt unit fixtures use virtual directories.
export const promptLocationNode = makeGlobalNode({
  service: LocationServiceMap.Service,
  layer: Layer.effect(
    LocationServiceMap.Service,
    Effect.gen(function* () {
      const bus = yield* Bus.Service
      return yield* LayerMap.make(
        (ref: Location.Ref) =>
          LayerNode.compile(LayerNode.group([PluginHooks.node, Image.node, Skill.node, Plugin.node]), {
            replacements: [
              Bus.node.replace(Layer.succeed(Bus.Service, bus)),
              Plugin.node.replace(Layer.mock(Plugin.Service, { awaitActivation: Effect.void })),
            ],
          }).pipe(Layer.merge(catalog(ref))) as unknown as Layer.Layer<
            LocationServices,
            FileSystem.DirectoryNotFoundError
          >,
      )
    }),
  ),
  deps: [Bus.node],
})
