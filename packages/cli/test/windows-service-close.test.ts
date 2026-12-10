import { OpenCode } from "@opencode/client/promise"
import type { Info } from "@opencode/client/service"
import { readShutdownReceipt, requestStop, shutdownReceipt } from "@opencode/client/service-control"
import { expect, test } from "bun:test"
import { randomBytes } from "node:crypto"
import { mkdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "../../core/test/fixture/tmpdir"
import { isolatedEnv } from "./fixture/environment"

// The control transport is specific to Windows. This also allows verifying the real daemon locally
// when a Windows opencode-pty is available, without requiring a release build in the source suite.
test.skipIf(process.platform !== "win32")(
  "managed Windows service reports clients and exits after an explicit local stop",
  async () => {
    await using home = await tmpdir("opencode-windows-close-")
    const root = home.path
    const file = join(root, "state", "opencode", "service-local.json")
    const controller = new AbortController()
    let terminalPid: number | undefined
    let child: ReturnType<typeof Bun.spawn<"ignore", "ignore", "pipe">> | undefined
    try {
      await mkdir(join(root, "config"), { recursive: true })
      child = Bun.spawn(
        [process.execPath, join(import.meta.dir, "../src/index.ts"), "serve", "--service", "--port", "0"],
        { env: isolatedEnv(root), stdin: "ignore", stdout: "ignore", stderr: "pipe" },
      )
      const running = child
      const errors = new Response(running.stderr).text()
      const info = await until(async () => {
        if (running.exitCode !== null) throw new Error(`Managed service exited ${running.exitCode}: ${await errors}`)
        const record = await readFile(file, "utf8")
          .then((text) => JSON.parse(text) as Info)
          .catch(() => undefined)
        if (!record?.id || !record.controlToken || !record.password) return
        const authorization = "Basic " + Buffer.from("opencode:" + record.password).toString("base64")
        const response = await fetch(new URL("/api/info", record.url), {
          headers: { authorization },
          signal: AbortSignal.timeout(500),
        }).catch(() => undefined)
        await response?.body?.cancel()
        if (response?.ok)
          return { id: record.id, token: record.controlToken, pid: record.pid, url: record.url, authorization }
      })
      expect(info.pid).toBe(running.pid)
      const client = OpenCode.make({
        baseUrl: info.url,
        headers: { authorization: info.authorization },
        eventHeaders: { "x-opencode-client-kind": "tui" },
      })
      if (process.env.OPENCODE_PTY_BIN) {
        await client.experimental.persistentPty.create({
          sessionID: "ses_shutdown",
          command: process.env.ComSpec ?? "C:/Windows/System32/cmd.exe",
          args: ["/D", "/Q"],
          cwd: root,
          title: "Shutdown test",
          env: {},
        })
      }
      const stream = client.event.subscribe({ signal: controller.signal })[Symbol.asyncIterator]()
      expect((await stream.next()).value).toMatchObject({ type: "server.connected", data: { instanceID: info.id } })

      const desktopProof = randomBytes(32).toString("hex")
      expect(await requestStop({ ...info, desktopProof, mode: "idle" })).toEqual({
        status: "busy",
        clients: [{ kind: "tui" }],
      })
      expect(await readShutdownReceipt(file, info.id)).toBe(false)
      const result = await requestStop({ ...info, desktopProof, mode: "force" })
      expect(result.status).toBe("stopping")
      if (result.status === "stopping") terminalPid = result.terminalPid
      if (process.env.OPENCODE_PTY_BIN) expect(terminalPid).toBeGreaterThan(0)
      expect((await stream.next()).value).toMatchObject({ type: "server.shutdown", data: { instanceID: info.id } })
      expect(await shutdownReceipt(file, info.id)).toEqual(terminalPid ? { terminalPid } : {})
      expect(await running.exited).toBe(0)
      if (terminalPid) await until(() => Promise.resolve(processExited(terminalPid!) ? true : undefined))
      expect(await Bun.file(file).exists()).toBe(false)
    } finally {
      controller.abort()
      if (child && child.exitCode === null) {
        child.kill()
        await child.exited
      }
      // The test-launched daemon is tied to its service's owner connection. It may take a
      // short time to finish tearing down the Windows console even after that service exits.
      if (terminalPid) await until(() => Promise.resolve(processExited(terminalPid!) ? true : undefined))
    }
  },
  60_000,
)

async function until<T>(read: () => Promise<T | undefined>) {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    const value = await read()
    if (value !== undefined) return value
    await Bun.sleep(50)
  }
  throw new Error("Timed out waiting for the test service")
}

function processExited(pid: number) {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH"
  }
}
