import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { writeFile } from "node:fs/promises"
import path from "node:path"

// Hash the final NSIS bytes, including any signature, without buffering the installer.
export async function writeManifest(installer: string, version: string) {
  const url = path.basename(installer)
  if (!/^[\w.-]+\.exe$/i.test(url)) throw new Error("Expected a Windows installer asset name")
  const hash = createHash("sha512")
  let size = 0
  for await (const chunk of createReadStream(installer)) {
    size += chunk.length
    hash.update(chunk)
  }
  if (!size) throw new Error("Empty Windows installer")
  const sha512 = hash.digest("base64")
  // JSON is valid YAML. The GitHub provider appends the relative filename to the release tag.
  const manifest = { version, files: [{ url, sha512, size }], path: url, sha512, releaseDate: new Date().toISOString() }
  await writeFile(path.join(path.dirname(installer), "latest.yml"), JSON.stringify(manifest, null, 2) + "\n")
}
