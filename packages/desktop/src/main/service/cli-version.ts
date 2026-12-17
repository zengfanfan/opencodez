import { join } from "node:path"
import { desktopHomes } from "../lifecycle/profile"

// The bundled CLI registers under its private XDG_STATE_HOME, even during early window startup.
export function stableServiceFile(userData: string) {
  return join(userData, desktopHomes.XDG_STATE_HOME, "opencode", "service.json")
}

export function parseCliVersion(output: string) {
  const marker = output.lastIndexOf(" v")
  const version = marker === -1 ? output : output.slice(marker + 2)

  if (!version) throw new Error("V2 CLI did not provide a version")

  return version
}

// A failed or malformed CLI lookup must never be interpreted as ephemeral port 0.
export function parseServicePort(output: string) {
  const port = output.trim()
  if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) throw new Error("Invalid CLI service port")
  return Number(port)
}

export function serviceVersion(input: {
  readonly channel: "local" | "dev" | "beta" | "prod"
  readonly isolated?: boolean
  readonly mode: "initial" | "reconnect"
  readonly version: string
}) {
  if (input.mode === "reconnect") return undefined

  if (input.channel === "beta" && !input.isolated) return undefined

  return input.version
}

// Retrying on timeout can also replace a server stuck in a migration longer than 120 s, which is accepted.
export function shouldRetryEnsure(version: string | undefined, message: string) {
  if (version !== undefined) return false

  return (
    message === "Background service failed to start" ||
    message === "Timed out waiting for the background service to start"
  )
}

// The upstream cleaner removes every sibling stage. Keep a separate root in both directions.
export function stagePath(version: string, arch = process.arch) {
  return ["cli-opencodez", stageName(version, arch)]
}

export function stageName(version: string, arch = process.arch) {
  return `${version}-${arch}`.replace(/[^a-zA-Z0-9._-]/g, "-")
}

export function keptStages(bundledVersion: string, runningVersion?: string, arch = process.arch) {
  const stages = [stageName(bundledVersion, arch)]

  if (runningVersion && runningVersion !== bundledVersion) stages.push(stageName(runningVersion, arch))

  return stages
}
