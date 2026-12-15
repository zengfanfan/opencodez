import { Schema } from "effect"

const registration = Schema.fromJsonString(Schema.Struct({
  url: Schema.String,
  password: Schema.String,
  browserToken: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
}))

// Check the service adopted by this desktop, not just the address found in the file.
export function browserTarget(text: string, current: { url: string; password: string | null } | undefined) {
  if (!current?.password) return

  const entry = Schema.decodeUnknownSync(registration)(text)
  const url = new URL(entry.url)

  if (url.hostname === "0.0.0.0") url.hostname = "127.0.0.1"

  if (url.hostname === "[::]") url.hostname = "[::1]"

  if (url.protocol !== "http:" || !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)) return

  if (url.username || url.password || url.origin !== current.url || entry.password !== current.password) return

  return { origin: url.origin, token: entry.browserToken }
}

export type Target = NonNullable<ReturnType<typeof browserTarget>>

// The desktop's "sidecar" becomes the web client's same-origin HTTP server.
export function browserPath(path: string, origin: string) {
  const match = /^\/server\/([a-zA-Z0-9_-]+)\/session\/(ses_[a-zA-Z0-9_-]+)$/.exec(path)

  if (!match || match[1] !== Buffer.from("sidecar").toString("base64url")) return "/"

  return "/server/" + Buffer.from(origin).toString("base64url") + "/session/" + match[2]
}

const secret = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{16,128}$/))

const pending = Schema.Struct({
  id: secret,
  code: Schema.String.check(Schema.isPattern(/^\d{6}$/)),
  browser: Schema.String,
  origin: Schema.String,
  expires: Schema.Number,
})

const ok = Schema.Struct({ ok: Schema.Literal(true) })

const lan = Schema.Struct({ origin: Schema.NullOr(Schema.String) })

export const responses = {
  heartbeat: Schema.Struct({ pending: Schema.Array(pending) }),
  decision: ok,
  ticket: Schema.Struct({ ticket: secret }),
  devices: Schema.Struct({
    devices: Schema.mutable(Schema.Array(Schema.Struct({
      id: Schema.String,
      browser: Schema.String,
      lastUsed: Schema.Number,
      expires: Schema.Number,
    }))),
  }),
  revoke: ok,
  lan,
  "lan-set": lan,
}

export type Request = typeof pending.Type

export async function post<S extends Schema.Decoder<unknown>>(
  target: Target,
  action: keyof typeof responses,
  body: Readonly<Record<string, string | number | boolean>>,
  schema: S,
  signal: AbortSignal,
) {
  const response = await fetch(target.origin + "/auth/browser/" + action, {
    method: "POST",
    headers: { "content-type": "application/json", "x-opencode-browser-admin": target.token },
    body: JSON.stringify(body),
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(action === "lan-set" ? 30_000 : 5_000)]),
  })

  if (!response.ok) throw new Error("Browser service unavailable")

  return Schema.decodeUnknownSync(schema)(await response.json())
}

export type Approval =
  | { status: "idle" }
  | { status: "showing"; request: Request; target: Target }
  | { status: "stopped" }

type Event =
  | { type: "heartbeat"; pending: readonly Request[]; target: Target; now: number }
  | { type: "finished"; request: Request }
  | { type: "stop" }

// A replacement service (even at the same port) can never inherit a previous prompt.
export function transitionApproval(state: Approval, event: Event): Approval {
  if (event.type === "stop" || state.status === "stopped") return { status: "stopped" }

  if (event.type === "finished")
    return state.status === "showing" && state.request === event.request ? { status: "idle" } : state

  const live = event.pending.filter((item) => item.expires > event.now)

  if (
    state.status === "showing" &&
    state.target.origin === event.target.origin &&
    state.target.token === event.target.token &&
    live.some((item) => item.id === state.request.id && item.code === state.request.code)
  )
    return state

  const request = live[0]

  return request ? { status: "showing", request, target: event.target } : { status: "idle" }
}
