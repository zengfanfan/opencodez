import { app, type BrowserWindow, dialog, shell, type WebContents } from "electron"
import { readFile } from "node:fs/promises"
import type { BuiltinMainContext } from "@opencode/plugin/gui/builtin"
import { nativeT } from "../native/translations"
import { homedir } from "node:os"
import { join } from "node:path"
import { SidecarCredentials } from "./sidecar-credentials"
import {
  browserPath,
  browserTarget,
  post,
  responses,
  transitionApproval,
  type Approval,
} from "./browser-protocol"

const routes = new WeakMap<WebContents, string>()

export function updateBrowserRoute(contents: WebContents, path: string) {
  routes.set(contents, path)
}

async function target() {
  const text = await readFile(desktopServiceFile(), "utf8")
  const found = browserTarget(text, SidecarCredentials.get())

  if (!found) throw new Error("Local service unavailable")

  return found
}

// Only a fixed set of operations crosses the built-in main plugin boundary. Never return network or decoder errors
// from this layer: a malformed service registration or response can contain credentials.
export function browserManagement(
  signal: AbortSignal,
  active: () => BrowserWindow | null,
): NonNullable<BuiltinMainContext["browserAccess"]> {
  const unavailable = () => {
    throw new Error("Browser management unavailable")
  }

  return {
    open: () => openInBrowser(active(), signal),
    devices: async () =>
      target().then((service) => post(service, "devices", {}, responses.devices, signal)).catch(unavailable),
    revoke: async (id) => {
      await target().then((service) => post(service, "revoke", { id }, responses.revoke, signal)).catch(unavailable)
    },
    lan: async () => target().then((service) => post(service, "lan", {}, responses.lan, signal)).catch(unavailable),
    setLan: async (input) =>
      target().then((service) => post(service, "lan-set", input, responses["lan-set"], signal)).catch(unavailable),
  }
}

export async function openInBrowser(win: BrowserWindow | null | undefined, signal?: AbortSignal) {
  try {
    const route = win && !win.isDestroyed() ? routes.get(win.webContents) : undefined
    const service = await target()
    const path = browserPath(route ?? "/", service.origin)
    const result = await post(service, "ticket", {}, responses.ticket, signal ?? AbortSignal.timeout(5_000))

    if (signal?.aborted) return

    // Skip the generic external-link logger: the fragment holds a single-use sign-in ticket.
    await shell.openExternal(service.origin + path + "#oc-ticket=" + result.ticket)
  } catch {
    if (signal?.aborted) return

    const options = { type: "error", message: nativeT("desktop.browser.failed") } satisfies Electron.MessageBoxOptions

    if (win && !win.isDestroyed()) await dialog.showMessageBox(win, options)
    else if (process.platform !== "darwin") await dialog.showMessageBox(options)
  }
}

export function watchBrowserAccess(active: () => BrowserWindow | undefined | null) {
  const lifetime = new AbortController()

  let state: Approval = { status: "idle" }
  let prompt: AbortController | undefined
  let timer: NodeJS.Timeout | undefined
  let delay = 3_000

  const ask = async (shown: Extract<Approval, { status: "showing" }>, controller: AbortController) => {
    const request = shown.request

    const options = {
      type: "question",
      message: nativeT("desktop.browser.confirm"),
      detail: nativeT("desktop.browser.detail", {
        code: request.code,
        browser: request.browser,
        origin: request.origin,
      }),
      buttons: [nativeT("desktop.browser.deny"), nativeT("desktop.browser.allow")],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      signal: controller.signal,
    } satisfies Electron.MessageBoxOptions

    const expiry = setTimeout(() => controller.abort(), Math.max(0, request.expires - Date.now()))

    try {
      const parent = active()

      // Unparented message boxes block Electron on macOS.
      if (!parent && process.platform === "darwin") return

      const result = await (parent && (parent.isVisible() || process.platform === "darwin")
        ? dialog.showMessageBox(parent, options)
        : dialog.showMessageBox(options))

      if (controller.signal.aborted || state !== shown || request.expires <= Date.now()) return

      await post(shown.target, "decision", { id: request.id, allow: result.response === 1 }, responses.decision, controller.signal)
    } catch {
      // Pending requests reappear on the next successful heartbeat.
    } finally {
      clearTimeout(expiry)
      state = transitionApproval(state, { type: "finished", request })
    }
  }

  // Do not block heartbeats while a user reads a prompt. Cancellation and service replacement dismiss it.
  const tick = async () => {
    try {
      const service = await target()
      const { pending } = await post(service, "heartbeat", {}, responses.heartbeat, lifetime.signal)
      const next = transitionApproval(state, { type: "heartbeat", target: service, pending, now: Date.now() })

      if (state !== next) {
        prompt?.abort()
        state = next

        if (next.status === "showing") {
          prompt = new AbortController()
          void ask(next, prompt)
        }
      }

      delay = 3_000
    } catch {
      prompt?.abort()
      delay = Math.min(delay * 2, 12_000)
    }

    if (!lifetime.signal.aborted) timer = setTimeout(tick, delay)
  }

  // Avoid polling before the desktop has authenticated its first local server.
  const begin = () => {
    if (timer) return
    timer = setTimeout(tick, 0)
  }

  const remove = SidecarCredentials.onChange(begin)

  if (SidecarCredentials.get()) begin()

  return () => {
    remove()
    state = transitionApproval(state, { type: "stop" })
    lifetime.abort()
    prompt?.abort()
    clearTimeout(timer)
  }
}

function desktopServiceFile() {
  const local = process.env.OPENCODE_DESKTOP_SERVER_CHANNEL === "local"
  const isolated = !app.isPackaged && process.env.OPENCODE_DESKTOP_ISOLATED_SERVER === "1"

  const state = isolated
    ? app.getPath("userData")
    : (process.env.XDG_STATE_HOME ?? join(local ? app.getPath("home") : homedir(), ".local", "state"))

  return join(state, "opencode", local ? "service-local.json" : "service.json")
}
