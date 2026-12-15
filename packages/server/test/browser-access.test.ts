import { expect, setSystemTime } from "bun:test"
import { Effect, Option } from "effect"
import { HttpServer } from "effect/http"
import { join } from "node:path"
import { readFile, writeFile } from "node:fs/promises"
import { it } from "../../core/test/lib/effect"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { ServerProcess } from "../src/process"
import { ServerAuth } from "../src/auth"
import { browserDevices } from "../src/browser-devices"

it.live("browser sessions survive restarts, but revoked and rotated grants stay invalid", () =>
  Effect.gen(function* () {
    const root = yield* tmpdirScoped()
    const file = join(root.path, "devices")
    const config = { username: "opencode", password: Option.some("test") }
    const devices = browserDevices(file, "test")
    const now = Date.now()
    const first = devices.issue("Chrome", now + 10000)
    const other = devices.issue("Firefox", now + 10000)
    const legacy = ServerAuth.issueSession(config, now)
    if (!legacy) throw Error("missing legacy session")
    expect(yield* Effect.promise(() => readFile(file, "utf8"))).not.toContain(first)
    expect(devices.valid(first, now + 10000)).toBeFalse()
    // Upgrading an existing device file must keep modern authorizations, even if older
    // versions explicitly allowed password-signed sessions in the same file.
    yield* Effect.promise(async () => {
      const saved = JSON.parse(await readFile(file, "utf8"))
      await writeFile(file, JSON.stringify({ ...saved, legacy: true, blocked: [] }))
    })
    const upgraded = browserDevices(file, "test")
    expect(upgraded.instance).toBe(devices.instance)
    expect(upgraded.valid(first)).toBeTrue()
    expect(upgraded.valid(other)).toBeTrue()
    expect(ServerAuth.verifySession(legacy, { ...config, devices: upgraded })).toBeFalse()
    upgraded.revoke(upgraded.list().devices[0]!.id)
    const again = browserDevices(file, "test")
    expect(again.instance).toBe(devices.instance)
    expect(again.valid(first)).toBeFalse()
    expect(again.valid(other)).toBeTrue()
    expect(ServerAuth.verifySession(legacy, { ...config, devices: again })).toBeFalse()
    expect(again.list()).not.toHaveProperty("legacy")
    const saved = yield* Effect.promise(async () => JSON.parse(await readFile(file, "utf8")))
    expect(saved).not.toHaveProperty("legacy")
    expect(saved).not.toHaveProperty("blocked")
    expect(browserDevices(file, "rotated").valid(other)).toBeFalse()
    expect(browserDevices(file, "test").valid(other)).toBeFalse()
  }),
)

it.live("only desktop can approve, issue or revoke; a proof can be redeemed once", () =>
  Effect.gen(function* () {
    const root = yield* tmpdirScoped()
    const token = "a".repeat(64)
    const server = yield* ServerProcess.start<never, never>(
      { hostname: "127.0.0.1", port: 0, password: "test", database: { path: ":memory:" } },
      { browser: { file: join(root.path, "service"), token }, onListen: () => Effect.succeed(Effect.void) },
    )
    const origin = HttpServer.formatAddress(server.address)
    yield* Effect.promise(async () => {
      const post = (action: string, body: object = {}, headers: Record<string, string> = { origin }) =>
        fetch(origin + "/auth/browser/" + action, {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify(body),
        })
      const admin = (action: string, body: object = {}) => post(action, body, { "x-opencode-browser-admin": token })
      const info = (cookie: string) => fetch(origin + "/api/info", { headers: { cookie } })
      const cookie = (r: Response) => r.headers.get("set-cookie")?.split(";")[0] ?? ""
      expect((await post("request")).status).toBe(503)
      expect((await post("request", {}, { origin: "https://example.org" })).status).toBe(403)
      expect((await admin("heartbeat")).status).toBe(200)
      const req = await (await post("request", { remember: false })).json()
      expect(req.code).toMatch(/^\d{6}$/)
      expect((await post("request")).status).toBe(429)
      const { pending } = await (await admin("heartbeat")).json()
      expect(pending[0].code).toBe(req.code)
      expect(pending[0].proof).toBeUndefined()
      expect((await (await post("poll", { proof: req.code })).json()).status).toBe("expired")
      expect((await post("decision", { id: pending[0].id, allow: true })).status).toBe(403)
      expect((await admin("decision", { id: pending[0].id, allow: true })).status).toBe(200)
      const claims = await Promise.all([post("poll", { proof: req.proof }), post("poll", { proof: req.proof })])
      const granted = claims.filter((r) => cookie(r))
      expect(granted).toHaveLength(1)
      expect(granted[0]?.headers.get("set-cookie")).not.toContain("Max-Age")
      const first = cookie(granted[0]!)
      expect((await info(first)).status).toBe(200)
      expect((await fetch(origin + "/api/pair", { method: "POST", headers: { cookie: first } })).status).toBe(401)
      const legacy = ServerAuth.issueSession({ username: "opencode", password: Option.some("test") })
      const oldCookie = first.split("=")[0] + "=" + legacy
      expect((await info(oldCookie)).status).toBe(401)
      const authorization = "Basic " + btoa("opencode:" + legacy)
      expect((await fetch(origin + "/api/info", { headers: { authorization } })).status).toBe(401)
      expect((await (await post("status", {}, { origin, cookie: oldCookie })).json()).authenticated).toBeFalse()
      expect(await (await admin("devices")).json()).not.toHaveProperty("legacy")
      expect((await admin("revoke", { id: "legacy" })).status).toBe(404)
      for (const session of ["", first, oldCookie]) {
        for (const action of ["heartbeat", "decision", "ticket", "devices", "revoke", "lan-set"]) {
          expect((await post(action, { id: "all" }, { origin, cookie: session })).status).toBe(403)
        }
      }
      const timed = await (await admin("ticket")).json()
      const now = Date.now()
      try {
        setSystemTime(now + 61_000)
        expect((await post("exchange", timed)).status).toBe(401)
        await admin("heartbeat")
        const denied = await (await post("request")).json()
        const queue = await (await admin("heartbeat")).json()
        expect((await admin("decision", { id: queue.pending[0].id, allow: false })).status).toBe(200)
        expect((await (await post("poll", denied)).json()).status).toBe("denied")
        setSystemTime(now + 63_000)
        const late = await (await post("request")).json()
        setSystemTime(now + 184_000)
        expect((await (await post("poll", late)).json()).status).toBe("expired")
      } finally {
        setSystemTime()
      }
      const ticket = await (await admin("ticket")).json()
      const exchange = await post("exchange", ticket, { origin, cookie: oldCookie })
      expect(exchange.headers.get("set-cookie")).toContain("HttpOnly")
      expect(exchange.headers.get("set-cookie")).toContain("Max-Age=2592000")
      expect((await post("exchange", ticket)).status).toBe(401)
      const other = cookie(exchange)
      expect((await info(other)).status).toBe(200)
      const { devices } = await (await admin("devices")).json()
      expect(devices.length).toBe(2)
      const stale = await (await admin("ticket")).json()
      const stream = await fetch(origin + "/api/event", {
        headers: { cookie: first },
        signal: AbortSignal.timeout(5000),
      })
      const reader = stream.body?.getReader()
      if (!reader) throw Error("missing event stream")
      expect((await reader.read()).done).toBeFalse()
      expect((await admin("revoke", { id: devices[0].id })).status).toBe(200)
      const ended = await reader.read().then(
        (r) => r.done,
        (err) => err.name !== "TimeoutError",
      )
      expect(ended).toBeTrue()
      expect((await info(first)).status).toBe(401)
      expect((await info(other)).status).toBe(200)
      expect((await post("exchange", stale)).status).toBe(401)
      await post("logout", {}, { origin, cookie: other })
      expect((await info(other)).status).toBe(401)
    })
  }),
)
