import { expect, jest, test } from "bun:test"
import type { ControlRegistration } from "@opencode/client/service-control"
import { createCloseControl } from "./close-control-driver"

const service = { status: "ready", id: "server", pid: 10, token: "test" } as const

test("quit waits for the service and its terminal daemon after a positive response", async () => {
  jest.useFakeTimers()

  try {
    const exited = new Set<number>()

    const close = createCloseControl({
      read: async () => service,
      starting: () => false,
      request: async () => ({ status: "stopping", terminalPid: 11 }),
      receipt: async () => undefined,
      exited: (pid) => exited.has(pid),
    })

    let result: unknown

    const stop = close.stop("idle").then((value) => {
      result = value
    })

    await Promise.resolve()
    await Promise.resolve()
    exited.add(10)
    jest.advanceTimersToNextTimer()
    await Promise.resolve()
    expect(result).toBeUndefined()
    exited.add(11)
    jest.advanceTimersToNextTimer()
    await stop
    expect(result).toEqual({ status: "stopped" })
  } finally {
    jest.useRealTimers()
  }
})

test("a missed reply can be retried without issuing a stop to a replacement service", async () => {
  let registration: ControlRegistration = service
  let receipt: { terminalPid: number } | undefined
  const attempts: string[] = []

  const close = createCloseControl({
    read: async () => registration,
    starting: () => false,
    request: async ({ id }) => {
      attempts.push(id)

      return { status: "uncertain" }
    },
    receipt: async (id) => (id === service.id ? receipt : undefined),
    exited: (pid) => pid === 10 || pid === 11,
  })

  expect(await close.stop("force")).toEqual({ status: "pending" })
  registration = { ...service, id: "replaced", pid: 20 }
  expect(await close.stop("force")).toEqual({ status: "pending" })
  receipt = { terminalPid: 11 }
  expect(await close.stop("force")).toEqual({ status: "stopped" })
  expect(attempts).toEqual([service.id])
})
