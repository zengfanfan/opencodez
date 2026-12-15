import { randomBytes, randomInt, timingSafeEqual } from "node:crypto"
import { isLanRequest } from "./browser-lan"
import { IncomingMessage } from "node:http"
import { Effect, Option, Schema } from "effect"
import { HttpServerRequest, HttpServerResponse as Response } from "effect/http"
import { ServerAuth } from "./auth"
import { browserName, type BrowserDevices } from "./browser-devices"

type Pending = {
  id: string
  browser: string
  origin: string
  code: string
  expires: number
  remember: boolean
  approved?: boolean
}

type Lan = {
  origin: () => string | null
  set: (input: unknown) => Promise<{ origin: string | null }>
}

const Input = Schema.Struct({
  remember: Schema.optional(Schema.Boolean),
  id: Schema.optional(Schema.String),
  proof: Schema.optional(Schema.String),
  allow: Schema.optional(Schema.Boolean),
  ticket: Schema.optional(Schema.String),
})
const decode = Schema.decodeUnknownOption(Input)
const secret = () => randomBytes(32).toString("base64url")
const headers = { "cache-control": "no-store" }
const reply = (data: object, status = 200) => Response.jsonUnsafe(data, { status, headers })
const fail = (status: number) => reply({ error: "Browser authorization unavailable" }, status)
const local = (host: string) => ["localhost", "127.0.0.1", "[::1]"].includes(host)
const matches = (provided: string, expected: string) => {
  const bytes = Buffer.from(provided)
  return bytes.length === Buffer.byteLength(expected) && timingSafeEqual(bytes, Buffer.from(expected))
}

// A browser owns a request by its secret proof. The six digits are for human comparison only.
// A single process owns the maps, so consume and delete before any asynchronous operation.
export function browserAccess(options: {
  admin: string
  password: string
  devices: BrowserDevices
  urls: () => ReadonlyArray<string>
  port: number
  lan?: Lan
}) {
  const waiting = new Map<string, Pending>()
  const tickets = new Map<string, number>()
  const devices = options.devices
  let heartbeat = 0
  let nextRequest = 0
  const clear = () => {
    waiting.clear()
    tickets.clear()
  }
  const handle = Effect.fn("browser.access")(function* (request: HttpServerRequest.HttpServerRequest, action: string) {
    if (request.method !== "POST" || request.headers["content-type"]?.split(";")[0] !== "application/json")
      return fail(400)
    const length = Number(request.headers["content-length"])
    if (!Number.isSafeInteger(length) || length < 0 || length > 8192) return fail(413)
    const source = request.source
    const address = source instanceof IncomingMessage ? source.socket.remoteAddress : undefined
    const host = request.headers.host
    const url = URL.parse("http://" + host)
    if (!url || url.host !== host) return fail(403)
    const tls = source instanceof IncomingMessage && isLanRequest(source)
    const loopback =
      !tls &&
      local(url.hostname) &&
      Number(url.port || 80) === options.port &&
      (address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1")
    const origin = request.headers.origin
    const admin = request.headers["x-opencode-browser-admin"]
    const desktop = loopback && !origin && !!admin && matches(admin, options.admin)
    const secure =
      origin === "https://" + host && (tls ? options.lan?.origin() === origin : options.urls().includes(origin))
    if (!desktop && !(loopback && origin === url.origin) && !secure) return fail(403)
    const data = yield* request.json.pipe(Effect.orElseSucceed(() => null))
    const parsed = decode(data)
    if (Option.isNone(parsed)) return fail(400)
    const input = parsed.value
    const now = Date.now()
    for (const [proof, item] of waiting) if (item.expires <= now) waiting.delete(proof)
    for (const [ticket, expires] of tickets) if (expires <= now) tickets.delete(ticket)

    if (desktop) {
      if (action === "heartbeat") {
        heartbeat = now
        return reply({
          pending: [...waiting.values()]
            .filter((p) => p.approved === undefined)
            .map(({ id, code, browser, origin, expires }) => ({ id, code, browser, origin, expires })),
        })
      }
      if (action === "decision") {
        const item = [...waiting.values()].find((p) => p.id === input.id)
        if (!item || item.approved !== undefined || input.allow === undefined) return fail(409)
        item.approved = input.allow
        return reply({ ok: true })
      }
      if (action === "ticket") {
        if (tickets.size >= 32) return fail(429)
        const ticket = secret()
        tickets.set(ticket, now + 60_000)
        return reply({ ticket })
      }
      if (action === "devices") return reply(devices.list())
      if (action === "revoke" && input.id) {
        if (!devices.revoke(input.id)) return fail(404)
        clear()
        return reply({ ok: true })
      }
      if (action === "lan") return reply({ origin: options.lan?.origin() ?? null })
      if (action === "lan-set" && options.lan) {
        const lan = options.lan
        return yield* Effect.tryPromise(() => lan.set(data)).pipe(
          Effect.map((value) => reply(value)),
          Effect.orElseSucceed(() => fail(400)),
        )
      }
      return fail(400)
    }
    if (!origin) return fail(403)
    const name = ServerAuth.sessionCookieName(host)
    const current = request.cookies[name]
    const authenticated =
      !!current &&
      ServerAuth.verifySession(current, { username: "opencode", password: Option.some(options.password), devices })
    const browser = browserName(request.headers["user-agent"])
    const grant = (remember: boolean, body: object) => {
      const token = devices.issue(browser, now + ServerAuth.SESSION_TTL_SECONDS * 1000)
      return reply(body).pipe(
        Response.setCookieUnsafe(name, token, {
          path: "/",
          httpOnly: true,
          sameSite: "lax",
          secure,
          ...(remember ? { maxAge: "30 days" as const } : {}),
        }),
      )
    }
    if (action === "status") return reply({ instance: devices.instance, authenticated })
    if (action === "logout") {
      if (authenticated) {
        devices.logout(current)
        clear()
      }
      return reply({ ok: true }).pipe(
        Response.setCookieUnsafe(name, "", { path: "/", httpOnly: true, sameSite: "lax", secure, maxAge: "0 seconds" }),
      )
    }
    if (action === "exchange") {
      if (!loopback || !input.ticket || !tickets.delete(input.ticket)) return fail(401)
      return authenticated ? reply({ ok: true }) : grant(true, { ok: true })
    }
    if (action === "request") {
      if (now - heartbeat > 12_000) return fail(503)
      if (now < nextRequest || waiting.size >= 8) return fail(429)
      nextRequest = now + 1000
      const proof = secret()
      const code = String(randomInt(1000000)).padStart(6, "0")
      const expires = now + 120_000
      waiting.set(proof, { id: secret(), browser, origin, code, expires, remember: input.remember === true })
      return reply({ proof, code, expires })
    }
    if ((action === "poll" || action === "cancel") && input.proof) {
      const item = waiting.get(input.proof)
      if (!item || item.origin !== origin) return reply({ status: "expired" })
      if (action === "poll" && item.approved === undefined) return reply({ status: "pending" })
      waiting.delete(input.proof)
      if (action === "cancel") return reply({ ok: true })
      if (!item.approved) return reply({ status: "denied" })
      return grant(item.remember, { status: "approved" })
    }
    return fail(403)
  })
  return { handle }
}
