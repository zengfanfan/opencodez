import { Project } from "../project.js"
import { Model } from "@opencode/schema/model"
import { Location } from "../location.js"
import { Bus } from "../bus.js"
import { Instance } from "../instance/service.js"
import { SessionProjector } from "./projector.js"
import { SessionSchema } from "./schema.js"
import { RelativePath } from "../schema.js"
import { Agent } from "@opencode/schema/agent"
import type { Permission } from "@opencode/schema/permission"
import { App } from "../app.js"
import { Slug } from "../util/slug.js"
import path from "path"
import { SessionStore } from "./store.js"
import { SessionEvent } from "./event.js"
import { LocationServiceMap } from "../location-service-map.js"
import { DateTime, Effect } from "effect"
import { Money } from "@opencode/schema/money"
import { NotFoundError } from "./error.js"
import { validateModel } from "./validate-model.js"

type CreateBaseInput = {
  id?: SessionSchema.ID
  title?: string
  agent?: Agent.ID
  model?: Model.Ref
  metadata?: SessionSchema.Metadata
  permissions?: Permission.Ruleset
}
export type CreateInput = CreateBaseInput &
  ({ location: Location.Ref; parentID?: never } | { parentID: SessionSchema.ID; location?: never })

export const makeCreate = Effect.gen(function* () {
  const app = yield* App.Service
  const projects = yield* Project.Service
  const store = yield* SessionStore.Service
  const instances = yield* Instance.Service
  const bus = yield* Bus.Service
  return Effect.fn("Session.create")(function* (input: CreateInput) {
    const sessionID = input.id ?? SessionSchema.ID.create()
    const recorded = yield* store.get(sessionID)
    if (recorded) return recorded
    const parent = input.parentID ? yield* store.get(input.parentID) : undefined
    if (input.parentID && parent === undefined) return yield* new NotFoundError({ sessionID: input.parentID })
    const location = parent?.location ?? (input.location && LocationServiceMap.canonical(input.location))
    if (location === undefined)
      return yield* Effect.die(new Error("Session.create requires either location or an existing parentID"))
    const project = yield* projects.resolve(location.directory)
    const data = {
      sessionID,
      slug: Slug.create(),
      version: app.version,
      projectID: project.id,
      parentID: input.parentID,
      location,
      subpath: RelativePath.make(path.relative(project.directory, location.directory).replaceAll("\\", "/")),
      title: input.title,
      agent: input.agent,
      // Children inherit metadata and permissions the way they inherit
      // location, so host policies that read them treat the family uniformly.
      metadata: input.metadata ?? parent?.metadata,
      permissions: input.permissions ?? parent?.permissions,
      model: input.model,
    }
    if (input.model) {
      // SDK instances can depend on the session identity and inherited metadata, even before persistence.
      const now = yield* DateTime.now
      yield* validateModel(
        instances,
        {
          ...data,
          id: sessionID,
          cost: Money.USD.zero,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: now, updated: now, recency: now },
        },
        input.model,
      )
    }
    const projected = yield* bus.publish(SessionEvent.Created, data, { location }).pipe(
      Effect.as({ type: "created" } as const),
      Effect.catchDefect((defect) => {
        if (!(defect instanceof SessionProjector.SessionAlreadyProjected)) {
          return Effect.die(defect)
        }
        // Concurrent creation lost the projection race. The existing Session identity wins.
        return store
          .get(sessionID)
          .pipe(
            Effect.flatMap((session) =>
              session ? Effect.succeed({ type: "existing", session } as const) : Effect.die(defect),
            ),
          )
      }),
    )
    if (projected.type === "existing") return projected.session
    // TODO: Restore recorded sessions onto replacement synchronized workspaces in a future API slice.
    const created = yield* store.get(sessionID)
    if (!created) return yield* Effect.die(new NotFoundError({ sessionID }))
    return created
  })
})
