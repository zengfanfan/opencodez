import { Config } from "@opencode/core/config"
import { Location } from "@opencode/core/location"
import { LocationServiceMap } from "@opencode/core/location-services"
import { Plugin } from "@opencode/core/plugin"
import { ShellSelect } from "@opencode/core/shell/select"
import { InvalidRequestError } from "@opencode/protocol/errors"
import type { Patch } from "@opencode/schema/config"
import { Effect } from "effect"
import { HttpServerRequest } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"
import { locationErrors, requestedDirectory } from "../location"

export const ConfigHandler = HttpApiBuilder.group(Api, "server.config", (handlers) =>
  Effect.gen(function* () {
    const locations = yield* LocationServiceMap.Service
    return handlers
      .handle("config.get", () => Config.Service.use((config) => config.entries()))
      .handle(
        "config.update",
        Effect.fn(function* (ctx) {
          const plugin = ctx.payload.plugin
          if (plugin?.projectID === undefined) return yield* updateConfig(ctx.payload)

          const location = yield* Location.Service
          const request = yield* HttpServerRequest.HttpServerRequest
          if (!requestedDirectory(request) || location.project.id !== plugin.projectID)
            return yield* new InvalidRequestError({
              field: "plugin.projectID",
              message: "The plugin switch must target the project at the requested location.",
            })
          if (ctx.payload.shell !== undefined || ctx.payload.models !== undefined)
            return yield* new InvalidRequestError({
              field: "plugin",
              message: "A project plugin switch cannot update global settings.",
            })

          const installed = (yield* Plugin.Service.use((plugins) => plugins.list())).find(
            (item) => item.id === plugin.id,
          )
          const source = installed?.source
          if (source?.type === "builtin" || source?.type === "sdk")
            return yield* new InvalidRequestError({
              field: "plugin.id",
              message: "This plugin does not have a project switch.",
            })

          // All views of the project write through the same canonical config service.
          return yield* updateConfig({ plugin }).pipe(
            Effect.provide(locations.get(Location.Ref.make({ directory: location.project.canonical }))),
            locationErrors,
          )
        }),
      )
      .handle(
        "config.shells",
        Effect.fn(function* () {
          const shell = yield* ShellSelect.Service
          if (!shell.list) return yield* Effect.die(new Error("Shell discovery is unavailable"))
          return yield* shell.list()
        }),
      )
  }),
)

const updateConfig = (patch: Patch) =>
  Config.Service.use((config) =>
    config.update ? config.update(patch).pipe(Effect.orDie) : Effect.die(new Error("Config updates are unavailable")),
  )
