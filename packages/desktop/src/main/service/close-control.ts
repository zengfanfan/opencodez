import type { ChildProcess } from "node:child_process"
import { homedir } from "node:os"
import { join } from "node:path"
import { app } from "electron"
import type { ConnectedClient, StopMode } from "@opencode/client/service-control"
import { createCloseControl } from "./close-control-driver"
import { desktopInstanceProof } from "./desktop-instance"
import { CHANNEL } from "../constants"
import { stableServiceFile } from "./cli-version"

const contenders = new Set<ChildProcess>()

let ensures = 0

let closing = false

export function setDesktopServiceClosing(value: boolean) {
  closing = value
}

export function trackDesktopServiceEnsure<T>(
  ensure: (options: {
    readonly canStart: () => boolean
    readonly onSpawn: (child: ChildProcess) => void
  }) => Promise<T>,
): Promise<T> {
  if (process.platform !== "win32") return ensure({ canStart: () => true, onSpawn: () => {} })
  ensures++

  return ensure({
    canStart: () => !closing,
    onSpawn: (child) => {
      contenders.add(child)
      child.once("close", () => contenders.delete(child))
    },
  }).finally(() => ensures--)
}

export function desktopServiceFile() {
  if (app.isPackaged && CHANNEL === "prod") return stableServiceFile(app.getPath("userData"))
  const local = process.env.OPENCODE_DESKTOP_SERVER_CHANNEL === "local"
  const isolated = !app.isPackaged && process.env.OPENCODE_DESKTOP_ISOLATED_SERVER === "1"

  const state = isolated
    ? app.getPath("userData")
    : (process.env.XDG_STATE_HOME ?? join(local ? app.getPath("home") : homedir(), ".local", "state"))

  return join(state, "opencode", local ? "service-local.json" : "service.json")
}

const control = createCloseControl({
  read: async () => (await import("@opencode/client/service-control")).readControlRegistration(desktopServiceFile()),
  starting: (owner?: number) => ensures > 0 || [...contenders].some((child) => child.pid !== owner),
  request: async (target, mode) =>
    (await import("@opencode/client/service-control")).requestStop({
      ...target,
      desktopProof: desktopInstanceProof,
      mode,
    }),
  receipt: async (id) => (await import("@opencode/client/service-control")).shutdownReceipt(desktopServiceFile(), id),
  // Signal zero only confirms disappearance. Permission failures and reused PIDs
  // leave the result uncertain. This path never sends a terminating signal.
  exited(pid) {
    try {
      process.kill(pid, 0)

      return false
    } catch (error) {
      return error instanceof Error && "code" in error && error.code === "ESRCH"
    }
  },
})

export type DesktopStopResult =
  | { readonly status: "busy"; readonly clients: readonly ConnectedClient[] }
  | { readonly status: "stopped" }
  | { readonly status: "pending" }
  | { readonly status: "unknown" }

export function stopDesktopService(mode: StopMode): Promise<DesktopStopResult> {
  return control.stop(mode)
}
