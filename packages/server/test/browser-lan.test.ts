import { expect, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { isLanRequest, makeLan } from "../src/browser-lan"

test("LAN TLS validates the identity, serves the local handler, restores and disables independently", async () => {
  const root = await mkdtemp(join(tmpdir(), "oc-lan-"))
  const file = join(root, "lan.json")
  const target = createServer((request, response) =>
    response.end(isLanRequest(request) ? "tls:" + request.url : request.url),
  )
  const first = makeLan(file, target)
  const second = makeLan(file, target)
  const third = makeLan(file, target)
  const key = join(root, "key.pem")
  const cert = join(root, "cert.pem")
  try {
    const generate = Bun.spawn(
      [
        "openssl",
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:P-256",
        "-nodes",
        "-days",
        "1",
        "-keyout",
        key,
        "-out",
        cert,
        "-subj",
        "/CN=localhost",
        "-addext",
        "subjectAltName=IP:127.0.0.1",
        "-addext",
        "basicConstraints=critical,CA:FALSE",
      ],
      { stderr: "pipe", stdout: "ignore" },
    )
    expect(await generate.exited, await new Response(generate.stderr).text()).toBe(0)
    const ca = await readFile(cert, "utf8")
    await new Promise<void>((resolve) => target.listen(0, "127.0.0.1", resolve))
    const address = target.address()
    if (!address || typeof address === "string") throw new Error("Expected TCP")
    const local = "http://127.0.0.1:" + address.port
    const config = { hostname: "127.0.0.1", port: address.port, cert, key }
    await expect(first.set({ ...config, port: 0 })).rejects.toThrow("port")
    await expect(first.set({ ...config, hostname: "0.0.0.0" })).rejects.toThrow("private address")
    await expect(first.set({ ...config, key: cert })).rejects.toThrow("certificate")
    await expect(first.set({ ...config, cert: file })).rejects.toThrow("readable")
    await expect(first.set({ ...config, hostname: "localhost" })).rejects.toThrow("certificate")
    await expect(first.set(config)).rejects.toThrow("port")
    expect(first.origin()).toBeNull()
    const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() })
    config.port = probe.port!
    await probe.stop(true)
    const origin = "https://127.0.0.1:" + config.port
    expect(await first.set(config)).toEqual({ origin })
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual(config)
    const get = (headers?: Record<string, string>) =>
      fetch(origin + "/api/info", { keepalive: false, headers, tls: { ca }, signal: AbortSignal.timeout(2000) })
    expect(await (await get()).text()).toBe("tls:/api/info")
    expect((await get({ origin: "https://other.example" })).status).toBe(403)
    expect((await get({ "x-opencode-browser-admin": "test" })).status).toBe(403)
    expect((await get({ host: "other.example" })).status).toBe(403)
    expect((await get({ host: "127.0.0.1:" + address.port })).status).toBe(403)
    expect((await get({ host: "localhost:" + config.port })).status).toBe(403)
    const plaintext = await fetch(origin.replace("https:", "http:"), { signal: AbortSignal.timeout(2000) }).catch(
      () => null,
    )
    expect(plaintext?.ok).not.toBe(true)
    await first.close()
    await second.restore()
    expect(second.origin()).toBe(origin)
    expect(await (await get()).text()).toBe("tls:/api/info")
    await second.set({ enabled: false })
    expect(second.origin()).toBeNull()
    await expect(get()).rejects.toThrow()
    await third.restore()
    expect(third.origin()).toBeNull()
    await writeFile(file, "invalid")
    await third.restore()
    expect(third.origin()).toBeNull()
    expect(await (await fetch(local + "/still-local")).text()).toBe("/still-local")
  } finally {
    await Promise.all([first.close(), second.close(), third.close()])
    target.close()
    target.closeAllConnections()
    await rm(root, { recursive: true, force: true })
  }
}, 15000) // OpenSSL, three real listeners and TLS shutdown on Windows.
