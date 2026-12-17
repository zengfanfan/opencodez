import { createHash, randomUUID } from "node:crypto"
import { createReadStream } from "node:fs"
import { lstat, readFile, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { gunzipSync } from "node:zlib"
import { displayVersion, releaseVersion } from "@opencode/util/opencodez"
import { Schema } from "effect"
import { installer } from "./release"

type Fetcher = (url: string, init: RequestInit) => Promise<Response>
const limit = 4 * 1024 * 1024
const release = Schema.Struct({
  tag_name: Schema.String,
  assets: Schema.Array(
    Schema.Struct({ name: Schema.String, size: Schema.Number, digest: Schema.NullOr(Schema.String) }),
  ),
})
const blockmap = Schema.Struct({
  version: Schema.Literal("2"),
  files: Schema.Tuple([
    Schema.Struct({
      offset: Schema.Literal(0),
      sizes: Schema.Array(Schema.Number),
      checksums: Schema.Array(Schema.String),
    }),
  ]),
})

async function download(fetcher: Fetcher, url: string, max: number) {
  const response = await fetcher(url, { signal: AbortSignal.timeout(15000), credentials: "omit" })
  if (!response.ok || !response.body) throw new Error("Release asset unavailable")
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const part = await reader.read()
    if (part.done) return Buffer.concat(chunks, size)
    size += part.value.length
    if (size > max) {
      await reader.cancel()
      throw new Error("Release asset too large")
    }
    chunks.push(part.value)
  }
}

function digest(bytes: Buffer) {
  return "sha256:" + createHash("sha256").update(bytes).digest("hex")
}

// A manual NSIS install can replace installer.exe but leave a valid map for an
// earlier version. Check the pair before electron-updater starts any range requests.
export async function prepareBaseline(cache: string, version: string, fetcher: Fetcher) {
  try {
    const tag = displayVersion(version)
    if (releaseVersion(tag) !== version) return false
    const file = join(cache, "installer.exe")
    const info = await lstat(file)
    if (!info.isFile() || !info.size) return false

    const url = "https://api.github.com/repos/zengfanfan/opencodez/releases/tags/" + tag
    const data = Schema.decodeUnknownSync(release)(JSON.parse((await download(fetcher, url, limit)).toString()))
    if (data.tag_name !== tag) return false
    const exe = data.assets.find((item) => item.name === installer)
    const map = data.assets.find((item) => item.name === installer + ".blockmap")
    if (!exe?.digest || exe.size !== info.size || !map?.digest || map.size <= 0 || map.size > limit) return false
    const hash = createHash("sha256")
    for await (const chunk of createReadStream(file)) hash.update(chunk)
    if ("sha256:" + hash.digest("hex") !== exe.digest) return false

    const path = join(cache, "current.blockmap")
    const local = await lstat(path).catch(() => undefined)
    if (local && !local.isFile()) return false
    const cached = local?.size === map.size ? await readFile(path) : undefined
    // Electron re-compresses maps. If the compressed bytes differ, obtain the
    // original asset for this exact tag, never the latest release's map.
    const hit = cached && digest(cached) === map.digest
    const bytes = hit
      ? cached
      : await download(
          fetcher,
          "https://github.com/zengfanfan/opencodez/releases/download/" + tag + "/" + map.name,
          map.size,
        )
    if (bytes.length !== map.size || digest(bytes) !== map.digest) return false
    const decoded = gunzipSync(bytes, { maxOutputLength: limit * 4 })
    const [block] = Schema.decodeUnknownSync(blockmap)(JSON.parse(decoded.toString())).files
    if (
      block.sizes.length !== block.checksums.length ||
      block.sizes.some((n) => !Number.isSafeInteger(n) || n <= 0) ||
      block.sizes.reduce((sum, n) => sum + n, 0) !== info.size
    )
      return false
    if (!hit) {
      const temp = path + "." + randomUUID()
      try {
        await writeFile(temp, bytes, { flag: "wx" })
        await rename(temp, path)
      } finally {
        await rm(temp, { force: true })
      }
    }
    return true
  } catch {
    // A missing release, offline API or locked cache cannot prevent a full update.
    return false
  }
}
