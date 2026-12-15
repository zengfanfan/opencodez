import { createPrivateKey, randomUUID, X509Certificate } from "node:crypto"
import { lookup } from "node:dns/promises"
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import type { IncomingMessage, Server } from "node:http"
import { createServer } from "node:https"
import { isIP } from "node:net"
import type { Duplex } from "node:stream"
import { networkInterfaces } from "node:os"
import { dirname, isAbsolute } from "node:path"
import { Schema } from "effect"

// Bun's HTTPS IncomingMessage socket is not a node:tls TLSSocket. Mark only the request
// objects our own TLS listener accepted, never a client-controlled header.
const secure = new WeakSet<IncomingMessage>()
export function isLanRequest(request: IncomingMessage) {
  return secure.has(request)
}

const Config = Schema.Struct({
  hostname: Schema.String,
  port: Schema.Number,
  cert: Schema.String,
  key: Schema.String,
})
type Config = typeof Config.Type

// Bind one address on this machine. Never use wildcard listeners or let DNS change the bind target after validation.
async function address(hostname: string) {
  if (
    !isIP(hostname) &&
    !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i.test(hostname)
  )
    throw new Error("Invalid LAN hostname")
  const local = Object.values(networkInterfaces()).flat()
  const addresses = isIP(hostname) ? [{ address: hostname }] : await lookup(hostname, { all: true })
  const found = addresses.find(
    ({ address }) =>
      local.some((entry) => entry?.address === address) &&
      (/^(?:10\.|127\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(address) ||
        /^(?:f[cd][\da-f]{2}:|::1$)/i.test(address)),
  )
  if (!found) throw new Error("Choose a hostname pointing to a private address on this computer")
  return found.address
}

async function pem(file: string) {
  if (!isAbsolute(file) || /^[\\/]{2}/.test(file)) throw new Error("Choose a local certificate or key file")
  const info = await stat(file)
  if (!info.isFile() || info.size > 1024 * 1024) throw new Error("Invalid certificate or key file")
  return readFile(file, "utf8")
}

async function prepare(config: Config) {
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) throw new Error("Invalid LAN port")
  const host = await address(config.hostname).catch(() => {
    throw new Error("Choose a hostname pointing to a private address on this computer")
  })
  const [cert, key] = await Promise.all([pem(config.cert), pem(config.key)]).catch(() => {
    throw new Error("Choose readable local certificate and key files")
  })
  // A client device must also trust the issuing authority. Never turn off client certificate validation.
  try {
    const chain = cert
      .match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g)
      ?.map((s) => new X509Certificate(s))
    if (!chain?.length || !chain[0].checkPrivateKey(createPrivateKey(key))) throw new Error()
    for (const [i, item] of chain.entries()) {
      if (!(Date.parse(item.validFrom) <= Date.now() && Date.now() < Date.parse(item.validTo))) throw new Error()
      const parent = chain[i + 1]
      if (parent && (!parent.ca || !item.verify(parent.publicKey))) throw new Error()
    }
    const name = config.hostname
    if (!(isIP(name) ? chain[0].checkIP(name) : chain[0].checkHost(name, { subject: "never" }))) throw new Error()
  } catch {
    throw new Error("Check the TLS certificate chain, validity dates, hostname and matching private key")
  }
  const name = isIP(config.hostname) === 6 ? `[${config.hostname}]` : config.hostname
  return { host, cert, key, url: new URL(`https://${name}:${config.port}`) }
}

function allowed(request: IncomingMessage, url: URL) {
  if (request.headers.host?.toLowerCase() !== url.host || request.headers["x-opencode-browser-admin"] !== undefined)
    return false
  if (request.headers.origin !== undefined && request.headers.origin !== url.origin) return false
  return true
}

async function listen(target: Server, config: Config, origin: () => string | null) {
  const { host, cert, key, url } = await prepare(config)
  const server = createServer({ cert, key, minVersion: "TLSv1.2" })
  const sockets = new Set<Duplex>()
  server.on("connection", (socket) => {
    sockets.add(socket)
    socket.once("close", () => sockets.delete(socket))
  })
  // Keep the original TLS transport and request. The main server owns the application and all authentication.
  server.on("request", (request, response) => {
    if (origin() !== url.origin || !allowed(request, url)) return response.writeHead(403).end()
    secure.add(request)
    target.emit("request", request, response)
  })
  server.on("upgrade", (request, socket, head) => {
    if (origin() !== url.origin || !allowed(request, url)) return socket.destroy()
    secure.add(request)
    if (!target.emit("upgrade", request, socket, head)) socket.destroy()
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", () => reject(new Error("Cannot listen on the selected LAN port")))
    server.listen(config.port, host, resolve)
  })
  return {
    origin: url.origin,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
        for (const socket of sockets) socket.destroy()
      }),
  }
}

// Only paths and the selected address go on disk. Serialize overlapping settings changes and service shutdown.
export function makeLan(file: string, target: Server) {
  let active: Awaited<ReturnType<typeof listen>> | undefined
  let pending = Promise.resolve()
  let closed = false
  function enqueue<T>(task: () => Promise<T>) {
    const result = pending.then(task)
    pending = result.then(
      () => {},
      () => {},
    )
    return result
  }
  const origin = () => active?.origin ?? null
  async function stop() {
    const previous = active
    active = undefined
    await previous?.close()
  }
  return {
    origin,
    restore: () =>
      enqueue(async () => {
        if (closed || active) return
        const text = await readFile(file, "utf8").catch(() => undefined)
        if (!text) return
        // A missing certificate on restart must not prevent the loopback service from booting.
        try {
          active = await listen(target, Schema.decodeUnknownSync(Schema.fromJsonString(Config))(text), origin)
        } catch {
          active = undefined
        }
      }),
    set: (input: unknown) =>
      enqueue(async () => {
        if (closed) throw new Error("Service is shutting down")
        if (Schema.is(Schema.Struct({ enabled: Schema.Literal(false) }))(input)) {
          await stop()
          await rm(file, { force: true })
          return { origin: null }
        }
        if (!Schema.is(Config)(input)) throw new Error("Invalid LAN settings")
        if (active) throw new Error("Turn off LAN access before changing its address or certificate")
        const { hostname, port, cert, key } = input
        const config = { hostname, port, cert, key }
        const temporary = file + "." + randomUUID() + ".tmp"
        const next = await listen(target, config, origin)
        try {
          await mkdir(dirname(file), { recursive: true, mode: 0o700 })
          await writeFile(temporary, JSON.stringify(config), { flag: "wx", mode: 0o600 })
          await rename(temporary, file)
          active = next
          return { origin: next.origin }
        } catch {
          await next.close()
          await rm(temporary, { force: true }).catch(() => {})
          throw new Error("Could not save LAN settings")
        }
      }),
    close: () =>
      enqueue(async () => {
        closed = true
        await stop()
      }),
  }
}
