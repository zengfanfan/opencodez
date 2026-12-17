import { expect, test } from "bun:test"
import { localShellEnvironment } from "../src/terminal-environment"

test("a restricted local shell only inherits the Windows runtime path", () => {
  const input = { SESSION_ONLY: "attached" }
  expect(localShellEnvironment(input)).toEqual(
    process.platform === "win32" ? { ...input, SystemRoot: process.env.SystemRoot } : input,
  )
  expect(input).toEqual({ SESSION_ONLY: "attached" })
  expect(localShellEnvironment({ SYSTEMROOT: "custom" })).toEqual({ SYSTEMROOT: "custom" })
  expect(localShellEnvironment(undefined)).toBeUndefined()
})
