import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { createConnection, createServer, type Socket } from "node:net"
import { join } from "node:path"
import { fallback } from "./service-probe.js"

const receiptLifetime = 24 * 60 * 60 * 1_000
const maxLine = 65_536
const requestTimeout = 3_000
const identifier = /^[a-zA-Z0-9_-]{1,80}$/
const proofPattern = /^[a-f0-9]{64}$/
const kinds = ["desktop", "tui", "web", "run", "unknown"] as const

export type ClientKind = (typeof kinds)[number]
export type ConnectedClient = { readonly kind: ClientKind }
export type StopMode = "idle" | "force"
export type StopResult =
  | { readonly status: "busy"; readonly clients: readonly ConnectedClient[] }
  | { readonly status: "stopping"; readonly terminalPid?: number }
  | { readonly status: "unknown" }
export type LocalStopResult = StopResult | { readonly status: "uncertain" }

type Identity = { readonly id: string; readonly token: string }
export type ControlRegistration =
  | { readonly status: "missing" | "unknown" }
  | { readonly status: "legacy"; readonly pid: number }
  | (Identity & { readonly status: "ready"; readonly pid: number })

/** Read the current control identity without making a network request or starting a service. */
export async function readControlRegistration(file: string): Promise<ControlRegistration> {
  try {
    const record: unknown = JSON.parse(await readFile(file, "utf8"))
    if (
      typeof record !== "object" ||
      record === null ||
      !("pid" in record) ||
      typeof record.pid !== "number" ||
      !Number.isSafeInteger(record.pid) ||
      record.pid <= 0
    )
      return { status: "unknown" }
    if (!("id" in record) || !("controlToken" in record)) return { status: "legacy", pid: record.pid }
    if (
      typeof record.id !== "string" ||
      !identifier.test(record.id) ||
      typeof record.controlToken !== "string" ||
      !proofPattern.test(record.controlToken)
    )
      return { status: "unknown" }
    return { status: "ready", id: record.id, pid: record.pid, token: record.controlToken }
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ENOENT"
      ? { status: "missing" }
      : { status: "unknown" }
  }
}

function validIdentity(input: Identity) {
  return process.platform === "win32" && identifier.test(input.id) && proofPattern.test(input.token)
}

function address(id: string) {
  return "\\\\.\\pipe\\opencode-service-" + id
}

function mac(token: string, ...parts: readonly unknown[]) {
  return createHmac("sha256", token).update(JSON.stringify(parts)).digest("hex")
}

function verified(value: unknown, expected: string) {
  return (
    typeof value === "string" &&
    proofPattern.test(value) &&
    timingSafeEqual(Buffer.from(value, "hex"), Buffer.from(expected, "hex"))
  )
}

function send(socket: Socket, message: unknown) {
  socket.write(JSON.stringify(message) + "\n")
}

function receive(socket: Socket): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let buffer = ""
    const cleanup = () => {
      socket.off("data", data)
      socket.off("close", closed)
    }
    const closed = () => {
      cleanup()
      reject(new Error("Service control connection closed"))
    }
    const data = (chunk: string) => {
      buffer += chunk
      if (buffer.length > maxLine) {
        socket.destroy()
        return
      }
      if (!buffer.includes("\n")) return
      cleanup()
      try {
        const message: unknown = JSON.parse(buffer.trimEnd())
        if (typeof message !== "object" || message === null || Array.isArray(message))
          throw new Error("Invalid service control message")
        resolve(message as Record<string, unknown>)
      } catch (error) {
        reject(error)
      }
    }
    socket.setEncoding("utf8")
    socket.on("data", data)
    socket.once("close", closed)
    if (socket.destroyed) closed()
  })
}

function bound(socket: Socket) {
  const timeout = setTimeout(() => socket.destroy(), requestTimeout)
  timeout.unref()
  socket.on("error", () => socket.destroy())
  socket.once("close", () => clearTimeout(timeout))
}

/** Only the instance with the independent local credential can accept or authenticate a stop. */
export async function listenControl(
  input: Identity & { readonly handle: (mode: StopMode, desktopProof: string) => Promise<StopResult> },
) {
  if (!validIdentity(input)) throw new Error("Invalid local service control identity")
  const sockets = new Set<Socket>()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.once("close", () => sockets.delete(socket))
    bound(socket)
    void exchange(socket, input).catch(() => socket.destroy())
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen({ path: address(input.id), writableAll: false, readableAll: false }, () => {
      server.off("error", reject)
      resolve()
    })
  })
  return () => {
    server.close()
    for (const socket of sockets) socket.destroy()
  }
}

async function exchange(
  socket: Socket,
  input: Identity & { readonly handle: (mode: StopMode, desktopProof: string) => Promise<StopResult> },
) {
  const hello = await receive(socket)
  if (typeof hello.nonce !== "string" || !proofPattern.test(hello.nonce)) return socket.destroy()
  const challenge = randomBytes(32).toString("hex")
  send(socket, {
    challenge,
    proof: mac(input.token, "hello", input.id, hello.nonce, challenge, process.pid),
    pid: process.pid,
  })
  const request = await receive(socket)
  const { mode, desktopProof } = request
  if (
    (mode !== "idle" && mode !== "force") ||
    typeof desktopProof !== "string" ||
    !proofPattern.test(desktopProof) ||
    !verified(request.proof, mac(input.token, "stop", input.id, hello.nonce, challenge, mode, desktopProof))
  )
    return socket.destroy()
  const result = await input.handle(mode, desktopProof)
  socket.end(JSON.stringify({ result, proof: mac(input.token, "result", input.id, challenge, result) }) + "\n")
}

export async function requestStop(
  input: Identity & {
    readonly pid: number
    readonly mode: StopMode
    readonly desktopProof: string
  },
): Promise<LocalStopResult> {
  if (!validIdentity(input)) return { status: "unknown" }
  const socket = createConnection(address(input.id))
  bound(socket)
  let dispatched = false
  try {
    const nonce = randomBytes(32).toString("hex")
    const hello = receive(socket)
    send(socket, { nonce })
    const { challenge, proof, pid } = await hello
    if (
      pid !== input.pid ||
      typeof challenge !== "string" ||
      !proofPattern.test(challenge) ||
      !verified(proof, mac(input.token, "hello", input.id, nonce, challenge, pid))
    )
      return { status: "unknown" }
    const reply = receive(socket)
    const { mode, desktopProof } = input
    dispatched = true
    send(socket, {
      mode,
      desktopProof,
      proof: mac(input.token, "stop", input.id, nonce, challenge, mode, desktopProof),
    })
    const { result, proof: resultProof } = await reply
    if (verified(resultProof, mac(input.token, "result", input.id, challenge, result)) && isResult(result))
      return result
    return { status: "uncertain" }
  } catch {
    return { status: dispatched ? "uncertain" : "unknown" }
  } finally {
    socket.destroy()
  }
}

function isResult(value: unknown): value is StopResult {
  if (typeof value !== "object" || value === null || !("status" in value)) return false
  if (value.status === "unknown") return true
  if (value.status === "stopping")
    return (
      !("terminalPid" in value) ||
      (typeof value.terminalPid === "number" && Number.isSafeInteger(value.terminalPid) && value.terminalPid > 0)
    )
  return (
    value.status === "busy" &&
    "clients" in value &&
    Array.isArray(value.clients) &&
    value.clients.every((client: ConnectedClient | null) => client !== null && kinds.includes(client.kind))
  )
}

function receipts(file = fallback()) {
  return file + ".shutdown"
}

/** Keep the intent available after the pipe and stream have closed, keyed to the disconnected instance. */
export async function writeShutdownReceipt(file: string | undefined, id: string, terminalPid?: number) {
  if (!identifier.test(id)) throw new Error("Invalid service shutdown receipt identity")
  const directory = receipts(file)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const temporary = join(directory, id + "." + randomBytes(8).toString("hex") + ".tmp")
  try {
    await writeFile(temporary, JSON.stringify({ at: Date.now(), terminalPid }), { flag: "wx", mode: 0o600 })
    await rename(temporary, join(directory, id))
  } finally {
    await rm(temporary, { force: true }).catch(() => {})
  }
  // Old confirmations are unnecessary. Only touch names owned by this receipt store.
  await readdir(directory)
    .then(async (files) => {
      for (const name of files) {
        if (name === id || !identifier.test(name)) continue
        const path = join(directory, name)
        const info = await stat(path).catch(() => undefined)
        if (info?.isFile() && Date.now() - info.mtimeMs > receiptLifetime)
          await rm(path, { force: true }).catch(() => {})
      }
    })
    .catch(() => {})
}

export async function shutdownReceipt(
  file: string | undefined,
  id: string,
): Promise<{ terminalPid?: number } | undefined> {
  if (!identifier.test(id)) return
  const receipt: unknown = await readFile(join(receipts(file), id), "utf8")
    .then((text) => JSON.parse(text))
    .catch(() => undefined)
  if (typeof receipt !== "object" || receipt === null || !("at" in receipt) || typeof receipt.at !== "number") return
  const age = Date.now() - receipt.at
  if (!Number.isFinite(age) || age < 0 || age > receiptLifetime) return
  if (!("terminalPid" in receipt)) return {}
  if (typeof receipt.terminalPid === "number" && Number.isSafeInteger(receipt.terminalPid) && receipt.terminalPid > 0)
    return { terminalPid: receipt.terminalPid }
}

export async function readShutdownReceipt(file: string | undefined, id: string) {
  return (await shutdownReceipt(file, id)) !== undefined
}
