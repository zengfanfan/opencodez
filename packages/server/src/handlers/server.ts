import { IncomingMessage } from "node:http"
import { isLanRequest } from "../browser-lan"
import { browserLease } from "../middleware/authorization"
import { browserName } from "../browser-devices"
import { hostname } from "node:os"
import { Duration, Effect } from "effect"
import { HttpServerRequest, HttpServerResponse } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { PersistentPty } from "@opencode/core/persistent-pty"
import { UnauthorizedError } from "@opencode/protocol/errors"
import { Api } from "../api"
import { ServerAuth } from "../auth"
import { ServerInfo } from "../server-info"
import { ServerPairing } from "../pairing"

export const ServerHandler = HttpApiBuilder.group(Api, "server.server", (handlers) =>
  Effect.gen(function* () {
    const pairing = yield* ServerPairing.Service
    const auth = yield* ServerAuth.Config

    return handlers
      .handle("server.info", () =>
        Effect.gen(function* () {
          const info = yield* ServerInfo.Service
          return {
            version: info.app.version ?? "unknown",
            pid: process.pid ?? 0,
            hostname: hostname() || undefined,
            urls: info.urls(),
            paths: info.paths,
            capabilities: { persistentPty: PersistentPty.available },
          }
        }),
      )
      .handle("server.pair", () =>
        Effect.gen(function* () {
          // A delegated browser cannot use a second pairing link to evade its own revocation.
          if (browserLease(yield* HttpServerRequest.HttpServerRequest))
            return yield* new UnauthorizedError({ message: "Use the desktop to pair a new device" })
          return yield* pairing.issue(auth.devices?.epoch())
        }),
      )
      .handle(
        "server.connect",
        Effect.fn(function* (ctx) {
          const request = yield* HttpServerRequest.HttpServerRequest
          // Browser navigations ask for HTML; everything else is an API client that wants the token.
          const browser = request.headers.accept?.includes("text/html") === true
          const token = (yield* pairing.consume(ctx.params.code, auth.devices?.epoch()))
            ? (auth.devices?.issue(
                browserName(request.headers["user-agent"]),
                Date.now() + ServerAuth.SESSION_TTL_SECONDS * 1000,
              ) ?? ServerAuth.issueSession(auth))
            : undefined
          if (token === undefined) {
            if (!browser) return yield* new UnauthorizedError({ message: "Pairing link expired or already used" })
            return HttpServerResponse.text(
              "This pairing link expired or was already used. Run `opencode pair` to get a new one.",
              { status: 401 },
            )
          }
          if (!browser) return { token }
          return HttpServerResponse.redirect(auth.devices ? "/#oc-paired" : "/").pipe(
            HttpServerResponse.setCookieUnsafe(ServerAuth.sessionCookieName(request.headers.host), token, {
              path: "/",
              httpOnly: true,
              secure:
                (request.source instanceof IncomingMessage && isLanRequest(request.source)) ||
                (yield* ServerInfo.Service).urls().includes("https://" + request.headers.host),
              sameSite: "lax",
              maxAge: Duration.seconds(ServerAuth.SESSION_TTL_SECONDS),
            }),
          )
        }),
      )
  }),
)
