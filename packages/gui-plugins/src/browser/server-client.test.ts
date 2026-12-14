import { NodeHttpClient } from "@effect/platform-node"
import { expect, test } from "bun:test"
import { Effect, Schema, Stream } from "effect"
import { createServer } from "node:http"
import { browserServerClient } from "./server-client"

test("only the built-in pane's event stream to its own service carries the desktop identity", async () => {
  const requests: Array<{ path: string; kind: string | null; instance: string | null }> = []

  const server = createServer((request, response) => {
    const path = request.url ?? ""

    requests.push({
      path,
      kind: request.headers["x-opencode-client-kind"]?.toString() ?? null,
      instance: request.headers["x-opencode-desktop-instance"]?.toString() ?? null,
    })

    if (path === "/api/event") {
      response.writeHead(200, { "content-type": "text/event-stream" })
      response.end('data: {"id":"evt_connected","type":"server.connected","data":{}}\n\n')

      return
    }

    response.writeHead(200, { "content-type": "application/json" })
    response.end(JSON.stringify({ version: "test", pid: 1, urls: [], paths: { tmp: "test" } }))
  })

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))

  try {
    const address = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }))(server.address())
    await Effect.runPromise(
      Effect.gen(function* () {
        const endpoint = {
          id: "test",
          url: `http://127.0.0.1:${address.port}`,
          headers: {},
          eventHeaders: {
            "x-opencode-client-kind": "desktop",
            "x-opencode-desktop-instance": "fixture-desktop",
          },
        }

        const local = yield* browserServerClient({ ...endpoint, sameMachine: true })
        const external = yield* browserServerClient({ ...endpoint, sameMachine: false })

        yield* local.server.info()
        yield* Stream.runHead(local.event.subscribe())
        yield* Stream.runHead(external.event.subscribe())
      }).pipe(Effect.provide(NodeHttpClient.layerNodeHttp)),
    )
  } finally {
    server.closeAllConnections()
    server.close()
  }

  expect(requests).toEqual([
    { path: "/api/info", kind: null, instance: null },
    { path: "/api/event", kind: "desktop", instance: "fixture-desktop" },
    { path: "/api/event", kind: null, instance: null },
  ])
})
