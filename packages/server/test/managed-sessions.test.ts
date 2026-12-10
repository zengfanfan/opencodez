import { expect, test } from "bun:test"
import { make as makeClient } from "../../client/src/promise/generated/client"
import { Effect } from "effect"
import { HttpServer } from "effect/http"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { ManagedSessions } from "../src/managed-sessions"
import { ServerProcess } from "../src/process"

const instanceID = "managed-server"
const desktopProof = "a".repeat(64)
const prepareTerminal = () => Promise.resolve({ pid: 123, resume: () => {} })

test("checks live clients before writing a receipt and counts unproved desktop claims", async () => {
  const sessions = ManagedSessions.make(instanceID)
  const writes = new Array<number | undefined>()
  const write = async (pid?: number) => {
    writes.push(pid)
  }
  expect(await sessions.stop("idle", desktopProof, write)).toEqual({ status: "unknown" })
  sessions.ready(prepareTerminal)
  const owned = sessions.admit(ManagedSessions.client({ "x-opencode-desktop-instance": desktopProof }))
  const unknown = sessions.admit(ManagedSessions.client({ "x-opencode-client-kind": "desktop" }))
  if (owned.status !== "admitted" || unknown.status !== "admitted") throw new Error("expected admission")
  expect(await sessions.stop("idle", desktopProof, write)).toEqual({ status: "busy", clients: [{ kind: "unknown" }] })
  expect(writes).toEqual([])
  unknown.release()
  expect(await sessions.stop("idle", desktopProof, write)).toEqual({ status: "stopping", terminalPid: 123 })
  expect(writes).toEqual([123])
})

test("holds the gate while the receipt is written and reopens it on failure", async () => {
  const sessions = ManagedSessions.make(instanceID)
  let resumed = false
  sessions.ready(async () => ({
    resume: () => {
      resumed = true
    },
  }))
  const receipt = Promise.withResolvers<void>()
  const stop = sessions.stop("idle", desktopProof, () => receipt.promise)
  expect(sessions.admit({ kind: "tui" })).toEqual({ status: "pending", result: stop })
  receipt.reject(new Error("receipt failed"))
  expect(await stop).toEqual({ status: "unknown" })
  expect(resumed).toBe(true)
  expect(sessions.admit({ kind: "tui" }).status).toBe("admitted")
  expect(await sessions.stop("idle", desktopProof, async () => {})).toEqual({
    status: "busy",
    clients: [{ kind: "tui" }],
  })
})

it.live(
  "the managed server reports connected clients and sends an unfiltered shutdown frame",
  () =>
    Effect.gen(function* () {
      const directory = (yield* tmpdirScoped("opencode-managed-sessions-")).path
      const launched: { sessions?: ReturnType<typeof ManagedSessions.make> } = {}
      const server = yield* ServerProcess.start(
        {
          hostname: "127.0.0.1",
          port: 0,
          password: "secret",
          database: { path: ":memory:" },
          models: { fetch: false },
          config: { directory, project: false, content: "{}" },
          fs: { filewatcher: false },
        },
        {
          instanceID,
          onListen: (_address, _shutdown, sessions) =>
            Effect.sync(() => {
              launched.sessions = sessions
              return Effect.void
            }),
        },
      )
      const sessions = launched.sessions
      if (!sessions) throw new Error("expected managed client registry")
      const controller = yield* Effect.acquireRelease(
        Effect.sync(() => new AbortController()),
        (controller) => Effect.sync(() => controller.abort()),
      )
      const baseUrl = HttpServer.formatAddress(server.address)
      const authorization = `Basic ${btoa("opencode:secret")}`
      const client = makeClient({ baseUrl, headers: { authorization } })
      const origin = "http://localhost:5173"
      const preflight = yield* Effect.promise(() =>
        fetch(new URL("/api/event", baseUrl), {
          method: "OPTIONS",
          headers: {
            origin,
            "access-control-request-method": "GET",
            "access-control-request-headers": "authorization,x-opencode-client-kind",
          },
          signal: AbortSignal.timeout(5_000),
        }),
      )
      expect(preflight.headers.get("access-control-allow-origin")).toBe(origin)
      expect(preflight.headers.get("access-control-allow-headers")).toContain("x-opencode-client-kind")

      const filtered = client.event.subscribe(
        { types: ["config.updated"] },
        { signal: controller.signal, headers: { "x-opencode-client-kind": "tui" } },
      )[Symbol.asyncIterator]()
      expect((yield* Effect.promise(() => filtered.next())).value).toMatchObject({
        type: "server.connected",
        data: { instanceID },
      })
      const write = async () => {}
      expect(yield* Effect.promise(() => sessions.stop("idle", desktopProof, write))).toEqual({
        status: "busy",
        clients: [{ kind: "tui" }],
      })
      expect((yield* Effect.promise(() => sessions.stop("force", desktopProof, write))).status).toBe("stopping")
      expect((yield* Effect.promise(() => filtered.next())).value).toMatchObject({
        type: "server.shutdown",
        data: { instanceID },
      })

      const late = client.event.subscribe(undefined, { signal: controller.signal })[Symbol.asyncIterator]()
      expect((yield* Effect.promise(() => late.next())).value).toMatchObject({
        type: "server.shutdown",
        data: { instanceID },
      })
      const rejected = yield* Effect.promise(() =>
        fetch(new URL("/api/config", baseUrl), { headers: { authorization }, signal: AbortSignal.timeout(5_000) }),
      )
      expect(rejected.status).toBe(503)
    }),
  15_000,
)
