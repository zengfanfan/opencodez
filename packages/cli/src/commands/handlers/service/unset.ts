import { Effect, Option } from "effect"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import { ServiceConfig } from "../../../services/service-config"

export default Runtime.handler(
  Commands.commands.service.commands.unset,
  Effect.fn("cli.service.unset")(function* (input) {
    if (input.key === "port") process.stderr.write("Resetting the port invalidates bookmarked browser addresses.\n")
    yield* ServiceConfig.unset(input.key, Option.getOrUndefined(input.name))
  }),
)
