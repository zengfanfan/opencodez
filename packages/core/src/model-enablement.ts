import { Model } from "@opencode/schema/model"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { Cause, Context, Effect, Fiber, Layer, Option, Queue, Schema, Stream } from "effect"
import { Bus } from "./bus.js"
import { KV } from "./kv.js"

export * as ModelEnablement from "./model-enablement.js"

export const key = "models:disabled"

export type Change = { readonly key: string; readonly disabled: boolean }
type Choices = ReadonlyMap<string, boolean>

export class Service extends Context.Service<
  Service,
  { readonly choices: () => Choices; readonly update: (changes: readonly Change[]) => Effect.Effect<void> }
>()("@opencode/ModelEnablement") {}

const decode = Schema.decodeUnknownOption(Schema.Union([Schema.Record(Schema.String, Schema.Boolean), Schema.Array(Schema.String)]))

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const kv = yield* KV.Service
    const bus = yield* Bus.Service
    const stored = Option.getOrUndefined(decode(yield* kv.get(key)))
    // Older builds stored an array of disabled IDs. Explicit false choices also let users restore models disabled
    // by an older settings switch in opencode.jsonc while leaving the file intact.
    let choices: Choices = new Map(Array.isArray(stored) ? stored.map((id) => [id, true]) : Object.entries(stored ?? {}))
    const writes = yield* Queue.unbounded<Choices, Cause.Done>()
    const worker = yield* Stream.fromQueue(writes).pipe(
      Stream.runForEach((snapshot) =>
        kv.set(key, Object.fromEntries(snapshot)).pipe(Effect.andThen(bus.publish(Model.Event.Updated, {}))),
      ),
      Effect.forkScoped,
    )
    // Drain accepted writes on a normal server shutdown before the database closes.
    yield* Effect.addFinalizer(() => Queue.end(writes).pipe(Effect.andThen(Fiber.join(worker))))

    return Service.of({
      choices: () => choices,
      update: (changes) =>
        Effect.sync(() => {
          if (!changes.some((change) => choices.get(change.key) !== change.disabled)) return
          const next = new Map(choices)
          for (const change of changes) next.set(change.key, change.disabled)
          // Apply and enqueue in one step so concurrent requests preserve the same order in memory and on disk.
          if (Queue.offerUnsafe(writes, next)) choices = next
        }),
    })
  }),
)

export const node = makeGlobalNode({ service: Service, layer, deps: [KV.node, Bus.node] })
