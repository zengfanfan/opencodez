import { expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { streamRetryDelay } from "../src/solid/connection"
import { createClientConnection } from "../src/solid"
import { OpenCode, type OpenCodeEvent } from "../src/promise"

test("stream retries spread out and stay within thirty seconds", () => {
  expect(streamRetryDelay(1, 0)).toBe(1000)
  expect(streamRetryDelay(2, 0)).toBe(1600)
  expect(streamRetryDelay(2, 1)).toBe(2000)
  expect(streamRetryDelay(1000, 1)).toBe(30000)
})

const connected = { id: "evt_connected", created: 1, type: "server.connected", data: {} }

// One fake server whose event streams stay open until the test writes to them or the client aborts.
function server() {
  const encoder = new TextEncoder()
  const streams: {
    headers: Headers
    write: (text: string) => void
    close: () => void
    error: (reason: Error) => void
    aborted: boolean
  }[] = []
  const api = OpenCode.make({
    baseUrl: "http://opencode.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      let controller!: ReadableStreamDefaultController<Uint8Array>
      const entry = {
        headers: request.headers,
        write: (text: string) => controller.enqueue(encoder.encode(text)),
        close: () => controller.close(),
        error: (reason: Error) => controller.error(reason),
        aborted: false,
      }
      const body = new ReadableStream<Uint8Array>({
        start(value) {
          controller = value
        },
        cancel() {
          entry.aborted = true
        },
      })
      request.signal.addEventListener("abort", () => {
        entry.aborted = true
        controller.error(request.signal.reason)
      })
      streams.push(entry)
      return new Response(body, { headers: { "content-type": "text/event-stream" } })
    },
  })
  return { api, streams }
}

function setup(input: ReturnType<typeof server>, idleTimeout: number) {
  const events: OpenCodeEvent[] = []
  return createRoot((dispose) => ({
    events,
    dispose,
    connection: createClientConnection(input.api, {
      idleTimeout,
      flushInterval: 0,
      onEvent: (event) => events.push(event),
    }),
  }))
}

async function until(check: () => boolean, timeout = 2_000) {
  const deadline = Date.now() + timeout
  while (!check()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for condition")
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

test("a stream that goes silent past the idle timeout is replaced", async () => {
  const fake = server()
  const ctx = setup(fake, 60)
  try {
    await until(() => fake.streams.length === 1)
    fake.streams[0].write(`data: ${JSON.stringify(connected)}\n\n`)
    await until(() => ctx.connection.status() === "connected")

    await until(() => fake.streams.length === 2)
    expect(fake.streams[0].aborted).toBe(true)
    expect(ctx.connection.internal.history().map((item) => item.data)).toContainEqual({
      status: "disconnected",
      attempt: 1,
      error: "Event stream stalled",
    })

    fake.streams[1].write(`data: ${JSON.stringify({ ...connected, id: "evt_connected_2" })}\n\n`)
    await until(() => ctx.connection.status() === "connected" && ctx.events.length === 2)
    expect(ctx.connection.error()).toBeUndefined()
  } finally {
    ctx.dispose()
  }
})

test("keepalive comments hold a quiet stream open", async () => {
  const fake = server()
  const ctx = setup(fake, 60)
  try {
    await until(() => fake.streams.length === 1)
    fake.streams[0].write(`data: ${JSON.stringify(connected)}\n\n`)
    await until(() => ctx.connection.status() === "connected")

    const heartbeat = setInterval(() => fake.streams[0].write(": heartbeat\n\n"), 20)
    await new Promise((resolve) => setTimeout(resolve, 250))
    clearInterval(heartbeat)

    expect(fake.streams).toHaveLength(1)
    expect(fake.streams[0].aborted).toBe(false)
    expect(ctx.connection.status()).toBe("connected")
    expect(ctx.events).toHaveLength(1)
  } finally {
    ctx.dispose()
  }
})

test("a forced resync replaces the stream immediately and only while connected", async () => {
  const fake = server()
  const ctx = setup(fake, 10_000)
  try {
    ctx.connection.internal.resync("too early")
    await until(() => fake.streams.length === 1)
    expect(fake.streams[0].aborted).toBe(false)
    fake.streams[0].write(`data: ${JSON.stringify(connected)}\n\n`)
    await until(() => ctx.connection.status() === "connected")

    const started = Date.now()
    ctx.connection.internal.resync("Network connection restored")
    await until(() => fake.streams.length === 2)
    expect(Date.now() - started).toBeLessThan(500)
    expect(fake.streams[0].aborted).toBe(true)
    expect(ctx.connection.internal.history().map((item) => item.data)).toContainEqual({
      status: "disconnected",
      attempt: 1,
      error: "Network connection restored",
    })
    fake.streams[1].write(`data: ${JSON.stringify(connected)}\n\n`)
    await until(() => ctx.connection.status() === "connected")
  } finally {
    ctx.dispose()
  }
})

test.each([
  ["closes", (stream: ReturnType<typeof server>["streams"][number]) => stream.close(), "Event stream disconnected"],
  [
    "fails",
    (stream: ReturnType<typeof server>["streams"][number]) => stream.error(new Error("contract failure")),
    "Transport: contract failure",
  ],
])("a stream the server %s reconnects and reports the disconnect", async (_name, end, message) => {
  const fake = server()
  const ctx = setup(fake, 10_000)
  try {
    await until(() => fake.streams.length === 1)
    fake.streams[0].write(`data: ${JSON.stringify(connected)}\n\n`)
    await until(() => ctx.connection.status() === "connected")

    end(fake.streams[0])
    await until(() => ctx.connection.status() === "reconnecting")
    expect(ctx.connection.error()).toBe(message)
    ctx.connection.wake()
    ctx.connection.wake()
    await until(() => fake.streams.length === 2)
  } finally {
    ctx.dispose()
  }
})

test("a reconnect does not ask the volatile event stream to replay", async () => {
  const fake = server()
  const ctx = setup(fake, 10_000)
  try {
    await until(() => fake.streams.length === 1)
    fake.streams[0].write(`data: ${JSON.stringify(connected)}\n\n`)
    fake.streams[0].write(`id: timeline-event-7\ndata: ${JSON.stringify({ ...connected, id: "evt_2" })}\n\n`)
    await until(() => ctx.events.length === 2)

    fake.streams[0].error(new Error("retry with event id"))
    await until(() => fake.streams.length === 2)
    ctx.connection.wake()
    expect(fake.streams[1].aborted).toBe(false)
    expect(fake.streams[1].headers.get("last-event-id")).toBeNull()
  } finally {
    ctx.dispose()
  }
})

test.each(["connected", "already stopping"] as const)(
  "a passive browser resubscribes after shutdown (%s)",
  async (kind) => {
    const fake = server()
    const events: OpenCodeEvent[] = []
    const ctx = createRoot((dispose) => ({
      dispose,
      connection: createClientConnection(fake.api, {
        retryAfterShutdown: true,
        onEvent: (event) => events.push(event),
      }),
    }))
    try {
      await until(() => fake.streams.length === 1)
      const data = { instanceID: "old" }
      if (kind === "connected") {
        fake.streams[0].write(`data: ${JSON.stringify({ ...connected, data })}\n\n`)
        await until(() => ctx.connection.status() === "connected")
      }
      const notice = { id: "evt_stop", created: 2, type: "server.shutdown", data }
      fake.streams[0].write(`data: ${JSON.stringify(notice)}\n\n`)
      await until(() => ctx.connection.status() === "reconnecting")
      ctx.connection.wake()
      await until(() => fake.streams.length === 2)
      const next = { ...connected, id: "evt_new", data: { instanceID: "new" } }
      fake.streams[1].write(`data: ${JSON.stringify(next)}\n\n`)
      await until(() => events.some((event) => event.id === next.id))
      expect(ctx.connection.status()).toBe("connected")
      expect(fake.streams[0].aborted).toBe(true)
    } finally {
      ctx.dispose()
    }
  },
)

test.each(["notice", "lost notice", "already stopping"] as const)(
  "intentional shutdown (%s) closes the client without trying to restart the server",
  async (kind) => {
    const fake = server()
    const shutdown = Promise.withResolvers<void>()
    const instanceID = "service-instance"
    const checked: string[] = []
    let reconnects = 0
    const ctx = createRoot((dispose) => ({
      dispose,
      connection: createClientConnection(fake.api, {
        onEvent() {},
        onShutdown: shutdown.resolve,
        didShutdown: async (id) => {
          checked.push(id)
          return kind === "lost notice"
        },
        reconnect: async () => {
          reconnects++
          return fake.api
        },
      }),
    }))
    try {
      await until(() => fake.streams.length === 1)
      const stream = fake.streams[0]
      if (kind !== "already stopping") {
        stream.write(`data: ${JSON.stringify({ ...connected, data: { instanceID } })}\n\n`)
        await until(() => ctx.connection.status() === "connected")
      }
      if (kind === "lost notice") stream.close()
      else
        stream.write(
          `data: ${JSON.stringify({ id: "evt_stop", created: 1, type: "server.shutdown", data: { instanceID } })}\n\n`,
        )
      await shutdown.promise
      expect(ctx.connection.status()).toBe("closed")
      expect(checked).toEqual(kind === "lost notice" ? [instanceID] : [])
      expect(reconnects).toBe(0)
      expect(fake.streams).toHaveLength(1)
    } finally {
      ctx.dispose()
    }
  },
)

test("client classification is sent only on the event stream", async () => {
  const seen: [string, string | null][] = []
  const api = OpenCode.make({
    baseUrl: "http://opencode.local",
    eventHeaders: { "x-opencode-client-kind": "tui" },
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      const path = new URL(request.url).pathname
      seen.push([path, request.headers.get("x-opencode-client-kind")])
      if (path === "/api/event")
        return new Response(`data: ${JSON.stringify(connected)}\n\n`, {
          headers: { "Content-Type": "text/event-stream" },
        })
      return Response.json({})
    },
  })
  const stream = api.event.subscribe()[Symbol.asyncIterator]()
  await stream.next()
  await stream.return?.()
  await api.server.info()
  expect(seen).toEqual([
    ["/api/event", "tui"],
    ["/api/info", null],
  ])
})
