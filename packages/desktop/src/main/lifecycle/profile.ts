import path from "node:path"

type Environment = Record<string, string | undefined>

export const desktopHomes = {
  XDG_DATA_HOME: "data",
  XDG_CONFIG_HOME: "config",
  XDG_STATE_HOME: "state",
  XDG_CACHE_HOME: "cache",
}

const overrides = new Set([
  "OPENCODE_DB",
  "OPENCODE_CONFIG",
  "OPENCODE_CONFIG_DIR",
  "OPENCODE_CONFIG_CONTENT",
  "OPENCODE_CLI_CONFIG_CONTENT",
  "OPENCODE_TEST_HOME",
  "OPENCODE_AUTH",
  "OPENCODE_AUTH_CONTENT",
  "OPENCODE_API_KEY",
  "OPENCODE_PASSWORD",
  "OPENCODE_SERVER_PASSWORD",
  "OPENCODE_DESKTOP_SERVER_CHANNEL",
  "OPENCODE_DESKTOP_ISOLATED_SERVER",
  "OPENCODE_PTY_HANDOFF",
  "OPENCODE_MODELS_PATH",
])

// Capture once, before XDG is redirected. A login shell can reintroduce the official
// config and service credentials, so apply the profile again after importing it.
export function desktopProfile(userData: string, original: Environment) {
  const homes: Environment = {}
  for (const [key, directory] of Object.entries(desktopHomes)) {
    homes[key] = path.join(userData, directory)
    homes[`OPENCODEZ_TERMINAL_${key}`] = original[key] ?? ""
  }
  return (env: Environment) => {
    for (const key of Object.keys(env)) {
      if (overrides.has(key.toUpperCase())) delete env[key]
    }
    Object.assign(env, homes)
    env.OPENCODEZ_DESKTOP = "1"
  }
}
