import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createServer, request, type RequestOptions, type IncomingMessage } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { gzipSync, gunzipSync } from "node:zlib"
import pkg from "electron-updater"
import { ElectronHttpExecutor } from "electron-updater/out/electronHttpExecutor.js"
import { prepareBaseline } from "./baseline"
import { installer, verifyRelease } from "./release"
import { configureFeed, ReleaseProvider } from "./release-provider"

const base = "https://github.com/zengfanfan/opencodez/releases/download"
const old = `${base}/v2.3.2z4/${installer}.blockmap`
const next = `${base}/v2.3.3z11/${installer}`
const size = 16384
const original = Buffer.concat([Buffer.alloc(size, 1), Buffer.alloc(size, 2)])
const target = Buffer.concat([Buffer.alloc(size, 1), Buffer.alloc(size, 3)])
const hash = (data: Buffer) => createHash("sha512").update(data).digest("base64")

function map(last: string) {
  return { version: "2", files: [{ name: "file", offset: 0, checksums: ["first", last], sizes: [size, size] }] }
}

const encode = (last: string) => gzipSync(JSON.stringify(map(last)))

async function client(root: string, port: number) {
  const config = join(root, "app-update.yml")
  await writeFile(config, "updaterCacheDirName: opencodez-updater\n")
  const app = new pkg.NsisUpdater(null, {
    name: "OpenCodeZ",
    version: "2.3.204",
    isPackaged: true,
    appUpdateConfigPath: config,
    userDataPath: root,
    baseCachePath: root,
    whenReady: async () => {},
    relaunch: () => {
      throw new Error("unexpected relaunch")
    },
    quit: () => {
      throw new Error("unexpected quit")
    },
    onQuit: () => {},
  })
  app.logger = null
  app.autoInstallOnAppQuit = false
  // Replace only Electron's network transport. Keep the NSIS updater, GitHub
  // resolver, cache, range downloader and digest checks from the pinned package.
  const executor = Object.assign(new ElectronHttpExecutor(), {
    createRequest(options: RequestOptions, callback: (res: IncomingMessage) => void) {
      return request({ hostname: "127.0.0.1", port, path: options.path, headers: options.headers }, callback)
    },
  })
  Object.assign(app, { httpExecutor: executor })
  configureFeed(app, "prod", "win32")
  // Inspect the provider installed by setFeedURL without contacting GitHub.
  const provider = (await app["clientPromise"]) as ReleaseProvider
  expect(provider).toBeInstanceOf(ReleaseProvider)
  const info = {
    version: "2.3.311",
    tag: "v2.3.3z11",
    files: [{ url: installer, size: target.length, sha512: hash(target) }],
  }
  verifyRelease(info)
  Object.assign(app, { updateInfoAndProvider: { info, provider } })
  return { app, provider }
}

test("both maps use the actual release tags and reject mismatched sources", async () => {
  const root = await mkdtemp(join(tmpdir(), "opencodez-maps-"))
  try {
    const { app, provider } = await client(root, 0)
    configureFeed(app, "prod", "darwin")
    configureFeed(app, "dev", "win32")
    configureFeed(app, "beta", "win32")
    expect(await app["clientPromise"]).toBe(provider)
    const urls = await provider.getBlockMapFiles(new URL(next), "2.3.204", "2.3.311")
    expect(urls.map(String)).toEqual([old, next + ".blockmap"])
    for (const url of [next.replace("z11", "z1"), next.replace("github.com", "example.com"), next + ".other"]) {
      expect(() => provider.getBlockMapFiles(new URL(url), "2.3.204", "2.3.311")).toThrow()
    }
    expect(() => provider.getBlockMapFiles(new URL(next), "2.3.311", "2.3.311")).toThrow()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test.each([
  "skip",
  "cache",
  "corrupt-cache",
  "no-installer",
  "missing",
  "bad-map",
  "wrong-cache",
  "shifted-cache",
  "older-release",
  "recompressed",
  "bad-size",
  "limited",
  "missing-digest",
  "broken-target-map",
  "tampered-installer",
  "tampered-map",
  "wrong-tag",
  "unavailable",
  "no-range",
  "staged",
  "bad-full",
])("NSIS download and verification: %s", async (mode) => {
  const root = await mkdtemp(join(tmpdir(), "opencodez-update-"))
  const cache = join(root, "opencodez-updater")
  const maps: string[] = []
  const ranges: string[] = []
  let full = 0
  let bytes = 0
  const server = createServer((req, res) => {
    const url = "https://github.com" + req.url
    if (url.endsWith(".blockmap")) {
      maps.push(url)
      if (url === next + ".blockmap")
        return res.end(mode === "broken-target-map" ? Buffer.from("invalid") : encode("new"))
      if (url !== old || mode === "missing" || mode === "bad-full") return res.writeHead(404).end()
      return res.end(mode === "bad-map" ? Buffer.from("broken") : encode("old"))
    }
    if (url !== next) return res.writeHead(404).end()
    const range = req.headers.range
    if (range) {
      ranges.push(range)
      if (mode !== "no-range") {
        bytes += size
        res.writeHead(206, { "Content-Range": `bytes ${size}-${target.length - 1}/${target.length}` })
        return res.end(target.subarray(size))
      }
    } else full++
    bytes += target.length
    res.end(mode === "bad-full" ? original : target)
  })
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const addr = server.address()
    if (!addr || typeof addr === "string") throw new Error("Missing local server")
    await mkdir(cache)
    if (mode !== "no-installer")
      await writeFile(join(cache, "installer.exe"), mode === "tampered-installer" ? target : original)
    // A valid older map can place a reusable chunk at the wrong offset. Without
    // repair this downloads the second half before falling back to the full file.
    if (mode === "shifted-cache") {
      const shifted = map("old")
      shifted.files[0]!.checksums.reverse()
      await writeFile(join(cache, "current.blockmap"), gzipSync(JSON.stringify(shifted)))
    }
    if (mode === "recompressed")
      await writeFile(join(cache, "current.blockmap"), gzipSync(JSON.stringify(map("old")), { level: 0 }))
    if (mode === "older-release") {
      // A manual install replaces installer.exe without replacing the preceding release's map.
      const older = map("old")
      older.files[0]!.sizes[1] = size - 1024
      await writeFile(join(cache, "current.blockmap"), gzipSync(JSON.stringify(older)))
    }
    if (mode === "corrupt-cache") await writeFile(join(cache, "current.blockmap"), "broken")
    if (mode === "cache" || mode === "wrong-cache")
      await writeFile(join(cache, "current.blockmap"), encode(mode === "cache" ? "old" : "new"))
    const { app } = await client(root, addr.port)
    const release = "https://api.github.com/repos/zengfanfan/opencodez/releases/tags/v2.3.2z4"
    const asset = (name: string, data: Buffer) => ({
      name,
      size: data.length,
      digest: mode === "missing-digest" ? null : "sha256:" + createHash("sha256").update(data).digest("hex"),
    })
    const published = map("old")
    if (mode === "bad-size") published.files[0]!.sizes[0] = size - 1
    const archive = mode === "bad-map" ? Buffer.from("broken") : gzipSync(JSON.stringify(published))
    const requests: string[] = []
    const fetcher = async (url: string) => {
      requests.push(url)
      if (mode === "limited") return new Response(null, { status: 403 })
      if (url === release && mode !== "unavailable")
        return Response.json({
          tag_name: mode === "wrong-tag" ? "v2.3.2z3" : "v2.3.2z4",
          assets: [asset(installer, original), asset(installer + ".blockmap", archive)],
        })
      if (url === old && mode !== "missing" && mode !== "bad-full")
        return new Response(mode === "tampered-map" ? encode("new") : archive)
      return new Response(null, { status: 404 })
    }
    app.disableDifferentialDownload = mode === "staged" || !(await prepareBaseline(cache, "2.3.204", fetcher))
    const delta = [
      "skip",
      "cache",
      "corrupt-cache",
      "wrong-cache",
      "shifted-cache",
      "older-release",
      "recompressed",
    ].includes(mode)
    const prepared = delta || mode === "no-range" || mode === "broken-target-map"
    expect(app.disableDifferentialDownload).toBe(!prepared)
    if (prepared) {
      expect(requests).toEqual(mode === "cache" ? [release] : [release, old])
      expect(JSON.parse(gunzipSync(await readFile(join(cache, "current.blockmap"))).toString())).toEqual(map("old"))
    }
    const ready: string[] = []
    app.on("update-downloaded", (event) => ready.push(event.downloadedFile))
    if (mode === "bad-full") {
      await expect(app.downloadUpdate()).rejects.toThrow(/sha512|checksum/i)
      expect(ready).toEqual([])
      expect(ranges).toEqual([])
      expect(full).toBe(1)
      return
    }
    const [path] = await app.downloadUpdate()
    expect(ready).toEqual([path])
    expect(hash(await readFile(path))).toBe(hash(target))
    expect(maps).toEqual(prepared ? [next + ".blockmap"] : [])
    expect(ranges).toEqual(delta || mode === "no-range" ? [`bytes=${size}-${target.length - 1}`] : [])
    expect(full).toBe(delta ? 0 : 1)
    expect(bytes).toBe(delta ? size : mode === "no-range" ? target.length * 2 : target.length)
    if (prepared && mode !== "broken-target-map") {
      const saved = gunzipSync(await readFile(join(cache, "current.blockmap")))
      expect(JSON.parse(saved.toString())).toEqual(map("new"))
    }
  } finally {
    server.closeAllConnections()
    server.close()
    await rm(root, { recursive: true, force: true })
  }
})
