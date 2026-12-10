export * as ServerEvent from "./server-event.js"

import { Event } from "./event.js"
import { optional } from "./schema.js"
import { Schema } from "effect"

export const Connected = Event.ephemeral({
  type: "server.connected",
  schema: { instanceID: optional(Schema.String) },
})
export const Shutdown = Event.ephemeral({
  type: "server.shutdown",
  schema: { instanceID: Schema.String },
})
export const Disposed = Event.ephemeral({ type: "global.disposed", schema: {} })

export const Definitions = Event.inventory(Connected, Shutdown, Disposed)
