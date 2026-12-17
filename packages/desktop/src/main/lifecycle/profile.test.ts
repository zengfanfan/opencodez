import { expect, test } from "bun:test"
import path from "node:path"
import { terminalEnvironment } from "../../../../core/src/terminal-environment"
import { desktopProfile } from "./profile"

test("shell import cannot redirect the fork's database, credentials, service or global configuration", () => {
  const original = { XDG_DATA_HOME: "custom", XDG_STATE_HOME: "old-state", PATH: "tools" }
  const env: Record<string, string> = { ...original }
  const apply = desktopProfile("profile", env)
  for (const source of ["parent", "shell"]) {
    Object.assign(env, {
      XDG_CONFIG_HOME: source,
      XDG_DATA_HOME: source,
      XDG_STATE_HOME: source,
      XDG_CACHE_HOME: source,
      OPENCODE_DB: source,
      OPENCODE_CONFIG: source,
      OPENCODE_CONFIG_DIR: source,
      OPENCODE_CONFIG_CONTENT: source,
      OPENCODE_CLI_CONFIG_CONTENT: source,
      OPENCODE_PASSWORD: source,
      OPENCODE_SERVER_PASSWORD: source,
      OPENCODE_API_KEY: source,
      OPENCODE_PTY_HANDOFF: source,
      OPENCODE_DESKTOP_SERVER_CHANNEL: source,
      OPENCODE_DESKTOP_ISOLATED_SERVER: source,
    })
    apply(env)
    expect(env).toMatchObject({
      XDG_DATA_HOME: path.join("profile", "data"),
      XDG_CONFIG_HOME: path.join("profile", "config"),
      XDG_CACHE_HOME: path.join("profile", "cache"),
      XDG_STATE_HOME: path.join("profile", "state"),
      OPENCODEZ_DESKTOP: "1",
    })
    expect(terminalEnvironment(env)).toEqual(original)
    expect(env.OPENCODEZ_DESKTOP).toBe("1")
  }
})

test("standalone clients keep their own environment", () => {
  const env = { XDG_CONFIG_HOME: "custom", OPENCODE_CONFIG_DIR: "local" }
  expect(terminalEnvironment(env)).toBe(env)
  expect(terminalEnvironment(undefined)).toBeUndefined()
})
