import { expect, test } from "bun:test"
import { randomBytes, randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  listenControl,
  readShutdownReceipt,
  requestStop,
  shutdownReceipt,
  writeShutdownReceipt,
} from "../src/service-control"

// The service only exposes this local transport on Windows.
test.skipIf(process.platform !== "win32")(
  "only the correct local identity can issue an authenticated stop",
  async () => {
    const identity = { id: randomUUID(), token: randomBytes(32).toString("hex") }
    const desktopProof = randomBytes(32).toString("hex")
    const received: Array<[string, string]> = []
    const close = await listenControl({
      ...identity,
      async handle(mode, proof) {
        received.push([mode, proof])
        return { status: "busy", clients: [{ kind: "tui" }] }
      },
    })
    try {
      const input = { ...identity, pid: process.pid, desktopProof, mode: "idle" } as const
      expect(await requestStop({ ...input, token: randomBytes(32).toString("hex") })).toEqual({ status: "unknown" })
      expect(await requestStop({ ...input, id: randomUUID() })).toEqual({ status: "unknown" })
      expect(await requestStop({ ...input, pid: process.pid + 1 })).toEqual({ status: "unknown" })
      expect(received).toEqual([])
      expect(await requestStop(input)).toEqual({ status: "busy", clients: [{ kind: "tui" }] })
      expect(received).toEqual([["idle", desktopProof]])
    } finally {
      close()
    }
  },
)

test("a shutdown receipt survives a later instance and is scoped to the service registration", async () => {
  const root = await mkdtemp(join(tmpdir(), "opencode-service-control-"))
  const file = join(root, "service.json")
  const first = randomUUID()
  const second = randomUUID()
  try {
    expect(await readShutdownReceipt(file, first)).toBe(false)
    await writeShutdownReceipt(file, first, 42)
    await writeShutdownReceipt(file, second)
    expect(await shutdownReceipt(file, first)).toEqual({ terminalPid: 42 })
    expect(await readShutdownReceipt(file, second)).toBe(true)
    expect(await readShutdownReceipt(join(root, "service-local.json"), first)).toBe(false)
    expect(await readShutdownReceipt(file, "../service.json")).toBe(false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
