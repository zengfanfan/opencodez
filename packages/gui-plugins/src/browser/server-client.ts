import { OpenCode } from "@opencode/client/effect"
import type { ServerEndpoint } from "@opencode/plugin/gui/main"
import { Effect } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"

export const browserServerClient = Effect.fnUntraced(function* (server: ServerEndpoint) {
  const http = yield* HttpClient.HttpClient

  // These Node requests bypass the renderer's header injection. The host supplies the desktop
  // identity only for the built-in pane's connection to its own service.
  const withHeaders = HttpClient.mapRequest(http, (request) => {
    const authorized = HttpClientRequest.setHeaders(request, server.headers)

    if (!server.eventHeaders || !server.sameMachine || request.method !== "GET") return authorized
    const target = new URL(request.url, server.url)

    if (target.origin !== new URL(server.url).origin || target.pathname !== "/api/event") return authorized

    return HttpClientRequest.setHeaders(authorized, server.eventHeaders)
  })

  return yield* OpenCode.make({ baseUrl: server.url }).pipe(Effect.provideService(HttpClient.HttpClient, withHeaders))
})
