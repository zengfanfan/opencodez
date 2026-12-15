import { expect, test } from "bun:test"
import { Schema } from "effect"
import { MenuRouteChanged, MenuRunAction } from "../../shared/ipc-rpc/menu"
import { browserPath, browserTarget, post, responses, transitionApproval } from "./browser-protocol"

const origin = "http://127.0.0.1:3084"

const token = "a".repeat(64)

const target = { origin, token }

const active = { url: origin, password: "fixture" }

test.each([
  [origin, "fixture", true],
  ["http://0.0.0.0:3084", "fixture", true],
  ["http://127.0.0.1:3085", "fixture", false],
  ["http://127.0.0.1:3084@attacker.invalid", "fixture", false],
  ["http://localhost.invalid:3084", "fixture", false],
  [origin, "replaced", false],
] as const)("only the adopted loopback service receives browser administration at %s", (url, password, valid) => {
  const text = JSON.stringify({ url, password, browserToken: token })

  expect(browserTarget(text, active)).toEqual(valid ? target : undefined)
  expect(browserTarget(text, undefined)).toBeUndefined()
})

test.each([
  ["/server/c2lkZWNhcg/session/ses_abc", "/server/aHR0cDovLzEyNy4wLjAuMTozMDg0/session/ses_abc"],
  ["/server/cmVtb3Rl/session/ses_abc", "/"],
  ["/server/c2lkZWNhcg/session/ses_abc#other", "/"],
  ["/server/c2lkZWNhcg/session/ses_abc/../../auth", "/"],
  ["//example.org", "/"],
  ["/settings", "/"],
  ["/", "/"],
])("only current sidecar sessions transfer to the browser: %s", (path, expected) => {
  const decoded = Schema.decodeUnknownSync(MenuRouteChanged.payloadSchema)({ path })

  expect(browserPath(decoded.path, origin)).toBe(expected)
})

test("the native browser action and bounded route use validated menu IPC", () => {
  expect(Schema.decodeUnknownSync(MenuRunAction.payloadSchema)({ action: "app.openBrowser" }).action).toBe("app.openBrowser")
  expect(() => Schema.decodeUnknownSync(MenuRouteChanged.payloadSchema)({ path: "a".repeat(513) })).toThrow()
})

test("an expired, cancelled, superseded or stopped approval never reuses a prompt", () => {
  const request = { id: token, code: "012345", browser: "Chrome", origin, expires: 300 }
  const initial = { type: "heartbeat", target, pending: [request], now: 100 } as const
  const shown = transitionApproval({ status: "idle" }, initial)

  expect(shown.status).toBe("showing")
  expect(transitionApproval(shown, initial)).toBe(shown)
  expect(transitionApproval(shown, { ...initial, now: 300 }).status).toBe("idle")
  expect(transitionApproval(shown, { ...initial, pending: [] }).status).toBe("idle")

  const replacement = transitionApproval(shown, {
    ...initial,
    target: { origin, token: "b".repeat(64) },
    pending: [{ ...request }],
  })

  expect(replacement).not.toBe(shown)
  expect(transitionApproval(replacement, { type: "finished", request })).toBe(replacement)
  expect(transitionApproval(transitionApproval(shown, { type: "stop" }), initial).status).toBe("stopped")
})

test("browser admin sends a JSON POST and never follows a redirect with its credential", async () => {
  const seen: string[] = []

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname

      seen.push(path)

      if (request.method !== "POST" || request.headers.get("x-opencode-browser-admin") !== token)
        return new Response(null, { status: 403 })

      if (request.headers.has("origin") || request.headers.get("content-type") !== "application/json")
        return new Response(null, { status: 400 })

      if (path.endsWith("/ticket") && (await request.text()) === "{}") return Response.json({ ticket: token })

      return Response.redirect(new URL("/forbidden", request.url))
    },
  })

  try {
    const service = { origin: server.url.origin, token }
    const signal = new AbortController().signal

    expect(await post(service, "ticket", {}, responses.ticket, signal)).toEqual({ ticket: token })
    await expect(post(service, "heartbeat", {}, responses.heartbeat, signal)).rejects.toThrow()
    expect(seen).toEqual(["/auth/browser/ticket", "/auth/browser/heartbeat"])
  } finally {
    await server.stop(true)
  }
})
