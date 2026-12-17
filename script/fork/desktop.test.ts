import { expect, spyOn, test } from "bun:test"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { checkOutputs, checkReleases, checkVersion } from "./desktop"

test("only a successful GitHub response establishes a first release or a newer build", async () => {
  const request = spyOn(globalThis, "fetch")
  try {
    request.mockResolvedValueOnce(Response.json([]))
    await checkReleases("v2.3.2z1")
    request.mockResolvedValueOnce(new Response(null, { status: 503 }))
    await expect(checkReleases("v2.3.2z1")).rejects.toThrow("503")
    request.mockResolvedValueOnce(Response.json([{ tag_name: "v2.3.2z1" }]))
    await expect(checkReleases("v2.3.2z1")).rejects.toThrow("already exists")
    request.mockResolvedValueOnce(Response.json([{ tag_name: "v2.3.2z1" }]))
    request.mockResolvedValueOnce(Response.json({ version: "2.3.203" }))
    await expect(checkReleases("v2.3.2z2")).rejects.toThrow("must increase")
  } finally {
    request.mockRestore()
  }
})

test("release checks use numeric order and reject reused or older versions", () => {
  checkVersion("v2.3.2z10", "2.3.209")
  checkVersion("v2.3.3z1", "2.3.210")
  expect(() => checkVersion("v2.3.2z10", "2.3.210")).toThrow()
  expect(() => checkVersion("v2.3.2z9", "2.3.210")).toThrow()
})

test("preflight refuses an existing package output before building", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "opencodez-build-"))
  try {
    await checkOutputs(dir)
    await mkdir(path.join(dir, "dist/desktop"), { recursive: true })
    await expect(checkOutputs(dir)).rejects.toThrow("Existing output")
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
