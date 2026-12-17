import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { NodeFileSystem, NodePath } from "@effect/platform-node"
import { Effect, Layer } from "effect"

import { cleanStages } from "./cli-stages"
import { stagePath } from "./cli-version"

describe("cleanStages", () => {
  test("same-version official binaries survive fork staging and cleanup", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "opencode-cli-fork-"))
    try {
      const official = path.join(root, "cli", "2.3.201-x64")
      const fork = path.join(root, ...stagePath("2.3.201", "x64"))
      mkdirSync(official, { recursive: true })
      mkdirSync(fork, { recursive: true })
      writeFileSync(path.join(official, "opencode-cli"), "official")
      expect(readdirSync(fork)).toEqual([])
      mkdirSync(path.join(root, ...stagePath("2.3.101", "x64")))
      await Effect.runPromise(
        cleanStages(path.join(fork, "opencode-cli")).pipe(
          Effect.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
        ),
      )
      expect(readdirSync(path.dirname(fork))).toEqual(["2.3.201-x64"])
      expect(readdirSync(official)).toEqual(["opencode-cli"])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test.each([
    { name: "upgrade", staged: ["2.0.18", "2.0.19", "2.0.20"], current: "2.0.20" },
    { name: "downgrade", staged: ["2.0.18", "2.0.19", "2.0.20"], current: "2.0.18" },
    { name: "prerelease", staged: ["2.0.20", "2.1.0-beta.1", "local"], current: "2.1.0-beta.1" },
    { name: "adopted server", staged: ["2.0.18", "2.0.19", "2.0.20"], current: "2.0.20", keep: ["2.0.19"] },
  ])("keeps only the current and adopted staged CLIs after $name", async (input) => {
    const root = mkdtempSync(path.join(tmpdir(), "opencode-cli-stages-"))

    try {
      input.staged.forEach((version) => {
        mkdirSync(path.join(root, version))
        writeFileSync(path.join(root, version, "opencode-cli"), version)
      })
      writeFileSync(path.join(root, "unrelated"), "")

      await Effect.runPromise(
        cleanStages(path.join(root, input.current, "opencode-cli"), { keep: input.keep }).pipe(
          Effect.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
        ),
      )

      expect(readdirSync(root).sort()).toEqual([input.current, ...(input.keep ?? []), "unrelated"].sort())
      expect(readdirSync(path.join(root, input.current))).toEqual(["opencode-cli"])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
