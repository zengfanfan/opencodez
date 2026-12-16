export * as ConfigPlugin from "./plugin.js"

import { Schema } from "effect"
import { optional } from "../schema.js"

export class Entry extends Schema.Class<Entry>("Config.Plugin.Entry")({
  package: Schema.String,
  options: Schema.Record(Schema.String, Schema.Unknown).pipe(optional),
}) {}

export const Toggle = Schema.Struct({
  toggle: Schema.Struct({
    id: Schema.NonEmptyString,
    enabled: Schema.Boolean,
    source: Schema.NonEmptyString.pipe(optional),
  }),
}).annotate({ identifier: "Config.Plugin.Toggle" })
export interface Toggle extends Schema.Schema.Type<typeof Toggle> {}

// Keep enablement in the ordered list without treating a preference as a package declaration.
export const Plugin = Schema.Union([Schema.String, Entry, Toggle])
export type Plugin = typeof Plugin.Type

export const Plugins = Plugin.pipe(Schema.Array)
