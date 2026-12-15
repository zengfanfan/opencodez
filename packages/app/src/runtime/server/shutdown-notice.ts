import type { ClientConnectionStatus } from "@opencode/client/solid"

// The local desktop exit already has its own window and tray flow.
export function shouldNotifyServerClosed(status: ClientConnectionStatus, ownDesktopServer: boolean) {
  return status === "closed" && !ownDesktopServer
}
