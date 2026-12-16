import { expect } from "bun:test"
import { Model } from "@opencode/core/model"
import { Provider } from "@opencode/core/provider"
import { Session } from "@opencode/schema/session"
import { Effect, Layer, Schema } from "effect"
import { it } from "../../core/test/lib/effect"
import { ServerFetch } from "../src/fetch"

const SessionResponse = Schema.Struct({ data: Schema.toEncoded(Session.Info) })
const SessionsResponse = Schema.Struct({ data: Schema.Array(Schema.toEncoded(Session.Info)) })

it.live("creates a child at its parent's location and lists it under the parent", () =>
  Effect.gen(function* () {
    const handler = yield* ServerFetch.make({
      app: { version: "test" },
      database: { path: ":memory:" },
      fs: { filewatcher: false },
    })
    const create = (body: unknown) =>
      Effect.promise(async () => {
        const response = await handler(
          new Request("http://opencode.local/api/session", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
        )
        expect(response.status).toBe(200)
        return Schema.decodeUnknownSync(SessionResponse)(await response.json()).data
      })
    const parent = yield* create({ title: "Parent" })
    const child = yield* create({ parentID: parent.id, title: "Child", location: { directory: "/unused" } })
    const response = yield* Effect.promise(() =>
      handler(new Request(`http://opencode.local/api/session?parentID=${parent.id}`)),
    )
    expect(response.status).toBe(200)
    const children = Schema.decodeUnknownSync(SessionsResponse)(yield* Effect.promise(() => response.json()))

    expect(child).toMatchObject({ parentID: parent.id, location: parent.location })
    expect(children.data.map((session) => session.id)).toEqual([child.id])
  }).pipe(Effect.scoped),
)

it.live("returns not found when creating a child of a missing session", () =>
  Effect.gen(function* () {
    const handler = yield* ServerFetch.make({
      app: { version: "test" },
      database: { path: ":memory:" },
      fs: { filewatcher: false },
    })
    const parentID = Session.ID.create()
    const response = yield* Effect.promise(() =>
      handler(
        new Request("http://opencode.local/api/session", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ parentID, title: "Child" }),
        }),
      ),
    )
    expect(response.status).toBe(404)
    expect(yield* Effect.promise(() => response.json())).toMatchObject({
      _tag: "SessionNotFoundError",
      sessionID: parentID,
    })
  }).pipe(Effect.scoped),
)

it.live("rejects invalid model selections before creating or mutating a session", () =>
  Effect.gen(function* () {
    const providerID = Provider.ID.make("test")
    const id = Model.ID.make("chat")
    const model = Model.Info.make({
      ...Model.Info.default(providerID, id),
      variants: [{ id: Model.VariantID.make("high") }],
    })
    const handler = yield* ServerFetch.make(
      {
        app: { version: "test" },
        database: { path: ":memory:" },
        fs: { filewatcher: false },
        models: { fetch: false },
      },
      { overrides: [Model.node.replace(Layer.mock(Model.Service, { available: () => Effect.succeed([model]) }))] },
    )
    const request = (path: string, body?: unknown) =>
      Effect.promise(() =>
        handler(
          new Request(
            "http://opencode.local/api/session" + path,
            body === undefined
              ? undefined
              : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
          ),
        ),
      )
    const sessionID = Session.ID.create()
    const path = "/" + sessionID
    const initial = { providerID, id, variant: "high" }
    const invalid = [
      { providerID, id: "missing" },
      { providerID, id, variant: "low" },
    ]
    for (const model of invalid) {
      const response = yield* request("", { id: sessionID, model })
      expect(response.status).toBe(400)
      expect(yield* Effect.promise(() => response.json())).toMatchObject({
        _tag: "InvalidRequestError",
        kind: model.variant ? "variant" : "model",
        message: expect.stringContaining(model.variant ?? model.id),
      })
      expect((yield* request(path)).status).toBe(404)
    }
    expect((yield* request(path + "/model", { model: initial })).status).toBe(404)
    expect((yield* request("", { id: sessionID, model: initial })).status).toBe(200)
    for (const model of invalid) {
      const response = yield* request(path + "/model", { model })
      expect(response.status).toBe(400)
      expect(yield* Effect.promise(() => response.json())).toMatchObject({
        _tag: "InvalidRequestError",
        kind: model.variant ? "variant" : "model",
        message: expect.stringContaining(model.variant ?? model.id),
      })
      const current = yield* request(path)
      expect(yield* Effect.promise(() => current.json())).toMatchObject({ data: { model: initial } })
    }
    expect((yield* request(path + "/model", { model: { providerID, id } })).status).toBe(204)
  }).pipe(Effect.scoped),
)
