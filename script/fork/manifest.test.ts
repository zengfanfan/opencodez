import { expect, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { writeManifest } from "./manifest"

test("the Windows manifest identifies the final bytes and only the relative installer name", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "opencodez-manifest-"))
  try {
    const url = "opencodez-desktop-win-x64.exe"
    const installer = path.join(dir, url)
    const manifest = path.join(dir, "latest.yml")
    await writeFile(installer, "")
    await expect(writeManifest(installer, "2.3.201")).rejects.toThrow("Empty")
    expect(await Bun.file(manifest).exists()).toBe(false)

    await writeFile(installer, "abc")
    await writeManifest(installer, "2.3.201")
    const sha512 = "3a81oZNherrMQXNJriBBMRLm+k6JqX6iCp7u5ktV05ohkpkqJ0/BqDa6PCOj/uu9RU1EI2Q86A4qmslPpUyknw=="
    expect(Bun.YAML.parse(await readFile(manifest, "utf8"))).toEqual({
      version: "2.3.201",
      files: [{ url, size: 3, sha512 }],
      path: url,
      sha512,
      releaseDate: expect.any(String),
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
