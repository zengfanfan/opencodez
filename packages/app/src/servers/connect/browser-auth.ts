import { Option, Schema } from "effect"

const Status = Schema.Struct({ instance: Schema.String, authenticated: Schema.Boolean })

const Request = Schema.Struct({ proof: Schema.String, code: Schema.String, expires: Schema.Number })

const Poll = Schema.Struct({ status: Schema.Literals(["pending", "approved", "denied", "expired"]) })

const Ok = Schema.Struct({ ok: Schema.Literal(true) })

type Status = typeof Status.Type

export type BrowserAccess = {
  instance: string
  authenticated: boolean
  failedTicket: boolean
}

export function supportsBrowserLogin(url: string | undefined, origin: string) {
  if (url !== origin) return false
  const host = URL.parse(origin)

  return (
    !!host &&
    (host.protocol === "https:" ||
      (host.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(host.hostname)))
  )
}

// Never let the router, analytics or a later visit see the desktop's single-use secret.
export function takeTicket(url: URL, clear: (path: string) => void) {
  if (!url.hash.startsWith("#oc-ticket=")) return
  clear(url.pathname + url.search)
  const ticket = url.hash.slice("#oc-ticket=".length)

  return /^[A-Za-z0-9_-]{1,256}$/.test(ticket) ? ticket : ""
}

type Action = "status" | "exchange" | "request" | "poll" | "cancel" | "logout"

async function post(action: Action, body: Readonly<Record<string, string | boolean>>, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(8000)

  return fetch("/auth/browser/" + action, {
    method: "POST",
    redirect: "error",
    cache: "no-store",
    credentials: "same-origin",
    mode: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
}

export async function browserStatus(): Promise<Status | undefined> {
  const response = await post("status", {}).catch(() => undefined)

  if (!response?.ok) return
  const status = Option.getOrUndefined(Schema.decodeUnknownOption(Status)(await response.json().catch(() => null)))

  if (status && /^[a-zA-Z0-9_-]{1,128}$/.test(status.instance)) return status
}

export async function startBrowserLogin(
  url: string | undefined,
  origin: string,
  ticket?: string,
): Promise<BrowserAccess | undefined> {
  if (!supportsBrowserLogin(url, origin)) return
  const exchanged = ticket ? await post("exchange", { ticket }).then(accepted, () => false) : false
  const status = await browserStatus()

  if (status)
    return {
      ...status,
      failedTicket: ticket !== undefined && !exchanged,
    }
}

async function accepted(response: Response) {
  return response.ok && Option.isSome(Schema.decodeUnknownOption(Ok)(await response.json().catch(() => null)))
}

export function signOut() {
  return post("logout", {}).then(accepted, () => false)
}

export type Approval =
  | { type: "idle" | "requesting" | "approved" | "offline" | "busy" | "failed" | "expired" | "denied" }
  | { type: "pending"; code: string; expires: number }

// The private proof stays in this closure and never becomes part of the UI state.
export async function requestApproval(remember: boolean, signal: AbortSignal, show: (state: Approval) => void) {
  const send = (state: Approval) => {
    if (!signal.aborted) show(state)
  }

  send({ type: "requesting" })

  try {
    const response = await post("request", { remember }, signal)

    if (response.status === 503) return send({ type: "offline" })
    if (response.status === 429) return send({ type: "busy" })
    if (!response.ok) return send({ type: "failed" })

    const request = Schema.decodeUnknownSync(Request)(await response.json())

    if (!/^\d{6}$/.test(request.code) || !request.proof) return send({ type: "failed" })
    const cancel = () => void post("cancel", { proof: request.proof }).catch(() => undefined)

    if (signal.aborted) return cancel()
    signal.addEventListener("abort", cancel, { once: true })

    try {
      send({ type: "pending", code: request.code, expires: request.expires })

      while (!signal.aborted) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(done, 2000)
          signal.addEventListener("abort", done, { once: true })

          function done() {
            clearTimeout(timer)
            signal.removeEventListener("abort", done)
            resolve()
          }
        })

        if (signal.aborted) return

        if (Date.now() >= request.expires) return send({ type: "expired" })
        const poll = await post("poll", { proof: request.proof }, signal)

        if (!poll.ok) return send({ type: "failed" })
        const answer = Schema.decodeUnknownSync(Poll)(await poll.json())

        if (answer.status === "pending") continue
        signal.removeEventListener("abort", cancel)

        return send({ type: answer.status })
      }
    } finally {
      signal.removeEventListener("abort", cancel)
    }
  } catch {
    send({ type: "failed" })
  }
}
