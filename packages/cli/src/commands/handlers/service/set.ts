import { Effect, Option } from "effect"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import { ServiceConfig } from "../../../services/service-config"

export default Runtime.handler(
  Commands.commands.service.commands.set,
  Effect.fn("cli.service.set")(function* (input) {
    if (input.restart) {
      if (input.key !== "remote" || Option.isSome(input.nestedValue))
        throw new Error("Use --restart only with service set remote true|false")
      return yield* ServiceConfig.changeRemote(input.value)
    }
    if (input.key === "port") process.stderr.write("Changing the port invalidates bookmarked browser addresses.\n")
    yield* ServiceConfig.set(input.key, input.value, Option.getOrUndefined(input.nestedValue))
  }),
)
