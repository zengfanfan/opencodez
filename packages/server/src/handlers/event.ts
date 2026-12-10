import { Event } from "@opencode/schema/event"
import { Effect, Stream } from "effect"
import { HttpServerResponse } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"
import { EventFeed } from "../event-feed"
import { ManagedSessions } from "../managed-sessions"

export const EventHandler = HttpApiBuilder.group(Api, "server.event", (handlers) =>
  Effect.gen(function* () {
    const feed = yield* EventFeed.Service
    const sessions = yield* ManagedSessions.Service
    return handlers.handleRaw("event.subscribe", (ctx) =>
      Effect.gen(function* () {
        const connected = {
          id: Event.ID.create(),
          type: "server.connected",
          data: { instanceID: sessions?.instanceID },
        } as const
        const output = Stream.unwrap(
          Effect.gen(function* () {
            if (!sessions)
              return Stream.make(EventFeed.frame(connected)).pipe(Stream.concat(yield* feed.subscribe(ctx.query.types)))

            const admitted = yield* ManagedSessions.admit(sessions, ManagedSessions.client(ctx.request.headers))
            const shutdown = () =>
              EventFeed.frame({
                id: Event.ID.create(),
                created: Date.now(),
                type: "server.shutdown",
                data: { instanceID: sessions.instanceID },
              })
            if (!admitted) return Stream.make(shutdown())

            // Shutdown is a per-connection control message. The event filter and a full feed queue
            // must not suppress it. The local receipt covers a lost socket during the final drain.
            const notice = Stream.fromEffect(sessions.shutdownNotice.pipe(Effect.map(shutdown)))
            return Stream.make(EventFeed.frame(connected)).pipe(
              Stream.concat(yield* feed.subscribe(ctx.query.types)),
              Stream.merge(notice),
            )
          }),
        )
        const heartbeat = Stream.tick("15 seconds").pipe(Stream.map(() => ": heartbeat\n\n"))
        return HttpServerResponse.stream(
          output.pipe(Stream.merge(heartbeat, { haltStrategy: "left" }), Stream.encodeText),
          {
            contentType: "text/event-stream",
            headers: {
              "Cache-Control": "no-cache, no-transform",
              "X-Accel-Buffering": "no",
              "X-Content-Type-Options": "nosniff",
            },
          },
        )
      }),
    )
  }),
)
