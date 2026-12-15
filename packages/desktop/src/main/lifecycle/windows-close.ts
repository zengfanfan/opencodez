import { app, BrowserWindow, dialog, Menu, nativeImage, Tray } from "electron"
import { fileURLToPath } from "node:url"
import path from "node:path"
import { nativeT, onNativeTranslations } from "../native/translations"
import { formatDesktopCloseClients } from "@opencode/app/i18n/desktop-native"
import { setDesktopServiceClosing, stopDesktopService } from "../service/close-control"
import { initialCloseState, transitionClose, type Choice, type Command, type Event } from "./close-machine"

export const usesWindowsClose = process.platform === "win32"

const windows = new Map<number, BrowserWindow>()

const startup = new Set<(open: boolean) => void>()

let state = initialCloseState()

let tray: Tray | undefined

let allowed: number | undefined

let startupRestored = false

let openAfterStartup = false

let lifecycle:
  | { readonly quit: () => void; readonly open: () => void; readonly browser: () => void; readonly bypass: () => boolean }
  | undefined

/** Takes over the last-window behavior before Electron shows the early window. */
export function installWindowsClose() {
  if (!usesWindowsClose) return

  // Electron otherwise exits automatically when the early window closes before the layers initialize.
  app.on("window-all-closed", keepApplicationOpen)

  const earlyQuit = (event: Electron.Event) => {
    if (lifecycle || shouldBypass()) return
    event.preventDefault()
    requestWindowsQuit()
  }

  app.on("before-quit", earlyQuit)
  app.once("will-quit", () => {
    app.off("before-quit", earlyQuit)
    app.off("window-all-closed", keepApplicationOpen)
    stopTranslations?.()
    tray?.destroy()
    tray = undefined
  })

  let stopTranslations: (() => void) | undefined

  try {
    const icons = app.isPackaged
      ? path.join(process.resourcesPath, "icons")
      : fileURLToPath(new URL("../../resources/icons", import.meta.url))

    const icon = nativeImage.createFromPath(path.join(icons, "icon.ico"))

    if (icon.isEmpty()) throw new Error("OpenCode tray icon is missing")
    tray = new Tray(icon)
    tray.on("click", openWindowsFromTray)

    const translate = () => {
      tray?.setToolTip(nativeT("desktop.menu.app"))
      tray?.setContextMenu(
        Menu.buildFromTemplate([
          { label: nativeT("desktop.tray.open"), click: openWindowsFromTray },
          { label: nativeT("desktop.menu.openBrowser"), click: () => lifecycle?.browser() },
          { label: nativeT("desktop.tray.quit"), click: () => requestWindowsQuit("force") },
        ]),
      )
    }

    translate()
    stopTranslations = onNativeTranslations(translate)
  } catch (error) {
    tray?.destroy()
    tray = undefined
    console.error("Failed to create the OpenCode tray", error)
  }
}

function keepApplicationOpen() {}

export function bindWindowsClose(input: NonNullable<typeof lifecycle>) {
  if (!usesWindowsClose) return
  lifecycle = input
}

export function windowsExitCommitted() {
  return usesWindowsClose && state.status === "committed"
}

export function windowsCloseInProgress() {
  return usesWindowsClose && state.status !== "ready"
}

export function suppressWindowsReveal() {
  return usesWindowsClose && (
    state.status === "checking" || state.status === "stopping" || state.status === "committed" ||
    ("background" in state && state.background)
  )
}

/** The early window may already be making a decision, so startup waits to restore the other windows. */
export function restoreWindowsAtStartup(): Promise<boolean> {
  const open = startupDisposition()

  if (open !== undefined) return Promise.resolve(open)

  return new Promise((resolve) => startup.add(resolve))
}

export function finishWindowsStartup() {
  if (!usesWindowsClose) return
  startupRestored = true

  if (openAfterStartup && !focusedWindow()) openWindowsFromTray()
  openAfterStartup = false
}

function startupDisposition() {
  if (!usesWindowsClose) return true

  // The early window stays alive when it is hidden. Adopt it and start its renderer normally.
  if (state.status === "ready") return true

  if (state.status === "committed") return false
}

export function wireWindowsClose(win: BrowserWindow) {
  if (!usesWindowsClose || windows.has(win.id)) return
  const id = win.id
  windows.set(id, win)

  win.on("close", (event) => {
    if (shouldBypass()) return

    if (allowed === id) {
      allowed = undefined

      return
    }

    event.preventDefault()
    dispatch({ type: "requested", request: { kind: "window", id } })
  })

  win.webContents.on("will-prevent-unload", () => dispatch({ type: "window.finished", id }))
  win.once("closed", () => {
    windows.delete(id)
    dispatch({ type: "window.finished", id })
  })
}

export function requestWindowsQuit(kind: "quit" | "force" = "quit") {
  if (shouldBypass()) return
  dispatch({ type: "requested", request: { kind } })
}

export function openWindowsFromTray() {
  if (shouldBypass()) return
  dispatch({ type: "show" })
}

function shouldBypass() {
  return windowsExitCommitted() || lifecycle?.bypass() === true
}

function dispatch(event: Event) {
  const result = transitionClose(state, event)
  state = result.state
  result.commands.forEach(perform)
  const disposition = startupDisposition()

  if (disposition === undefined) return

  for (const resolve of startup) resolve(disposition)
  startup.clear()
}

function perform(command: Command) {
  switch (command.type) {
    case "next":
      return dispatch({ type: "next", windows: [...windows.keys()], parent: focusedWindow()?.id })
    case "close":
      // The original Electron close event must finish before the replayed close can be allowed.
      setImmediate(() => {
        const win = windows.get(command.id)

        if (!win || win.isDestroyed()) return dispatch({ type: "window.finished", id: command.id })
        allowed = command.id
        win.close()
      })

      return
    case "hide":
      for (const id of command.windows) windows.get(id)?.hide()

      return
    case "reveal": {
      for (const id of command.windows) windows.get(id)?.showInactive()

      const parent = command.parent === undefined ? undefined : windows.get(command.parent)
      parent?.focus()

      return
    }

    case "suspend-service":
      return setDesktopServiceClosing(command.suspended)
    case "check":
      void Promise.resolve()
        .then(() => stopDesktopService(command.mode))
        .then(
          (result) => dispatch({ type: "service.checked", attempt: command.attempt, result }),
          () => dispatch({ type: "service.checked", attempt: command.attempt, result: { status: "pending" } }),
        )

      return
    case "ask":
      void ask(command).then(
        (choice) => dispatch({ type: "choice.made", choice, attempt: command.attempt, tray: !!tray }),
        () => dispatch({ type: "choice.made", choice: "cancel", attempt: command.attempt, tray: !!tray }),
      )

      return
    case "quit":
      if (lifecycle) return lifecycle.quit()

      return app.quit()
    case "report-failure":
      void showMessage(focusedWindow(), {
        type: "error",
        message: nativeT("desktop.close.failed"),
        detail: nativeT("desktop.close.failed.detail"),
      }).catch(() => undefined)

      return
    case "open":
      if (command.restoreHidden) {
        for (const win of windows.values()) win.showInactive()
      }

      if (lifecycle && startupRestored) return lifecycle.open()
      const win = focusedWindow()

      if (!win) {
        openAfterStartup = true

        return
      }

      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
  }
}

function focusedWindow() {
  return [...windows.values()].find((win) => win.isFocused()) ?? windows.values().next().value
}

async function ask(command: Extract<Command, { type: "ask" }>): Promise<Choice> {
  const available = !!tray && windows.size > 0
  const choices = available ? (["background", "quit"] as const) : (["quit"] as const)

  const labels = {
    background: nativeT("desktop.close.minimizeToTray"),
    quit: nativeT("desktop.close.quit"),
  }

  const detail =
    command.result.status === "busy"
      ? formatDesktopCloseClients(command.result.clients, nativeT)
      : nativeT("desktop.close.unknown")

  const parent = command.parent === undefined ? focusedWindow() : windows.get(command.parent)

  const { response } = await showMessage(parent, {
    type: "question",
    message: nativeT("desktop.close.confirm"),
    detail: available ? detail : `${detail}\n\n${nativeT("desktop.close.noTray")}`,
    buttons: choices.map((choice) => labels[choice]),
    // Windows reports this ID for Esc or the dialog close button even without a Cancel button.
    defaultId: available ? 0 : -1,
    cancelId: -1,
    noLink: true,
  })

  return choices[response] ?? "cancel"
}

function showMessage(parent: BrowserWindow | undefined, options: Electron.MessageBoxOptions) {
  return parent && !parent.isDestroyed() && parent.isVisible()
    ? dialog.showMessageBox(parent, options)
    : dialog.showMessageBox(options)
}
