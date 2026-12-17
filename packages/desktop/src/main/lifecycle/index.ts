export * as ApplicationLifecycle from "./index"

import { app, BrowserWindow } from "electron"
import type { Event } from "electron"
import { Context, Effect, Layer } from "effect"
import { watchBrowserAccess } from "../service/browser-access"
import { APP_SCHEME } from "../constants"
import { incomingLinks } from "./deep-link"
import { DeepLinks } from "../deep-links"
import { DesktopLogging, scoped } from "../native/logging"
import { initializeNativeTranslations } from "../native/translations"
import { DesktopStorage } from "../storage"
import { safeWebContentsURL } from "../windows/state"
import { getLastFocusedWindow, getMainWindows, mainWindows } from "../windows"
import type { Scope } from "@opencode/plugin/gui/host"
import { marks } from "./marks"
import {
  createDriver,
  isQuitting,
  preventsQuit,
  quitsWhenAllWindowsClosed,
  restoresWindows,
  type Handoff,
  type State,
} from "./machine"
import { initializeFirstLaunchOnboarding } from "./onboarding"
import { Shutdown } from "./shutdown"
import {
  bindWindowsClose,
  openWindowsFromTray,
  requestWindowsQuit,
  usesWindowsClose,
  windowsCloseInProgress,
  windowsExitCommitted,
} from "./windows-close"

export interface Interface {
  readonly relaunch: () => void
  readonly deepLinks: DeepLinks.Interface
  /** Where the app stands between running and exiting. */
  readonly state: () => State
  /**
   * Stops every plugin but the one whose scope is `keep`, then runs the handoff, or relaunches without one. When the
   * handoff fails, the stopped plugins start again before the promise rejects.
   */
  readonly restart: (keep: Scope, handoff?: Handoff) => Promise<void>
  readonly createWindow: () => BrowserWindow | undefined
  readonly restoreWindows: () => BrowserWindow[]
}

export class Service extends Context.Service<Service, Interface>()("opencode/desktop/ApplicationLifecycle") {}

const runtime = Layer.effect(
  Service,
  Effect.gen(function* () {
    const shutdown = yield* Shutdown.Service
    const storage = yield* DesktopStorage.Service
    // The first window is already loading. Use the persisted language before it can show a native recovery dialog.
    yield* initializeNativeTranslations(storage.state, app.getPreferredSystemLanguages())
    const context = yield* Effect.context()
    const runFork = Effect.runForkWith(context)
    const runPromise = Effect.runPromiseWith(context)
    const exits = new Set<NodeJS.Immediate>()

    // A hung step would otherwise leave every quit, or the app after a failed handoff, waiting on it forever.
    const driver = createDriver({
      stop: () =>
        runPromise(
          shutdown.stop.pipe(
            Effect.timeoutOrElse({
              duration: "10 seconds",
              orElse: () => Effect.logError("shutdown timed out, continuing anyway"),
            }),
          ),
        ),
      resume: () =>
        runPromise(
          shutdown.resume.pipe(
            Effect.timeoutOrElse({
              duration: "10 seconds",
              orElse: () => Effect.logError("resume timed out, continuing anyway"),
            }),
          ),
        ),
      // Electron records a cancelled quit only after `before-quit` returns. A stop with nothing to do finishes in a
      // microtask, so quitting from it would be overwritten and the app would stay alive with no windows. Quit on the
      // next tick instead.
      exit: (mode) => {
        const exit = setImmediate(() => {
          exits.delete(exit)

          if (mode === "relaunch") app.relaunch()
          app.quit()
        })

        exits.add(exit)
      },
    })

    const relaunch = () => {
      if (!windowsCloseInProgress()) driver.dispatch({ type: "exit.requested", mode: "relaunch" })
    }

    const windows = yield* mainWindows({
      appState: driver.state,
      relaunch,
      sessionEnding: () => driver.dispatch({ type: "session.ending" }),
    })

    const createWindow = () => {
      if (!windowsCloseInProgress()) return windows.create()
    }

    const restoreWindows = windows.restore

    const focusWindow = (win: BrowserWindow | null) => {
      if (!win) return

      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    }

    const active = () => getLastFocusedWindow() ?? getMainWindows()[0]
    const stopBrowserAccess = watchBrowserAccess(active)

    bindWindowsClose({
      quit: () => driver.dispatch({ type: "exit.requested", mode: "quit" }),
      open: () => {
        if (!restoresWindows(driver.state())) return
        const win = getLastFocusedWindow() ?? getMainWindows()[0]

        if (win) focusWindow(win)
        else restoreWindows()
      },
      bypass: () => isQuitting(driver.state()),
    })

    const deepLinks = yield* DeepLinks.make(focusWindow)

    if (process.platform === "win32") {
      const initial = incomingLinks(process.argv.slice(1), APP_SCHEME)
      if (initial.length) deepLinks.receive(initial)
    }

    const secondInstance = (_event: Event, argv: string[]) => {
      const urls = incomingLinks(argv, APP_SCHEME)

      if (urls.length) {
        runFork(Effect.logInfo("deep link received via second-instance", { urls }))
        deepLinks.receive(urls)
      }

      if (usesWindowsClose && (!urls.length || getMainWindows().length === 0)) openWindowsFromTray()
      else if (!urls.length) focusWindow(getLastFocusedWindow())
    }

    const openUrl = (event: Event, url: string) => {
      event.preventDefault()
      runFork(Effect.logInfo("deep link received via open-url", { url }))
      const links = incomingLinks([url], APP_SCHEME)
      if (links.length) deepLinks.receive(links)
    }

    const beforeQuit = (event: Event) => {
      if (usesWindowsClose && !windowsExitCommitted() && !isQuitting(driver.state())) {
        event.preventDefault()
        requestWindowsQuit()

        return
      }

      if (preventsQuit(driver.state())) event.preventDefault()
      driver.dispatch({ type: "before.quit" })
    }

    const willQuit = () => driver.dispatch({ type: "will.quit" })

    const childProcessGone = (_event: Event, details: Electron.Details) => {
      runFork(scoped("utility", Effect.logError("child process gone", { details })))
    }

    const renderProcessGone = (
      _event: Event,
      webContents: Electron.WebContents,
      details: Electron.RenderProcessGoneDetails,
    ) => {
      runFork(
        scoped("window", Effect.logError("app render process gone", { url: safeWebContentsURL(webContents), details })),
      )
    }

    const signal = () => {
      if (usesWindowsClose) requestWindowsQuit()
      else driver.dispatch({ type: "exit.requested", mode: "quit" })
    }

    const windowAllClosed = () => {
      if (quitsWhenAllWindowsClosed(driver.state(), process.platform)) app.quit()
    }

    const activate = () => {
      if (!restoresWindows(driver.state())) return

      if (BrowserWindow.getAllWindows().length === 0) restoreWindows()
    }

    let windowsWired = false

    app.on("second-instance", secondInstance)
    app.on("open-url", openUrl)
    app.on("before-quit", beforeQuit)
    app.on("will-quit", willQuit)
    app.on("child-process-gone", childProcessGone)
    app.on("render-process-gone", renderProcessGone)
    process.on("SIGINT", signal)
    process.on("SIGTERM", signal)
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        stopBrowserAccess()
        app.off("second-instance", secondInstance)
        app.off("open-url", openUrl)
        app.off("before-quit", beforeQuit)
        app.off("will-quit", willQuit)
        app.off("child-process-gone", childProcessGone)
        app.off("render-process-gone", renderProcessGone)
        app.off("window-all-closed", windowAllClosed)
        app.off("activate", activate)
        process.off("SIGINT", signal)
        process.off("SIGTERM", signal)
        exits.forEach(clearImmediate)
        exits.clear()
      }),
    )

    return Service.of({
      relaunch,
      deepLinks,
      state: driver.state,
      restart: (keep, handoff) =>
        windowsCloseInProgress() ? Promise.reject(new Error("A window close is in progress")) : driver.restart(keep, handoff),
      createWindow,
      restoreWindows: () => {
        // A quit that started while the layers loaded (the user closed the first window) opens no new window.
        if (!restoresWindows(driver.state())) return []

        if (!windowsWired) {
          windowsWired = true

          if (!usesWindowsClose) app.on("window-all-closed", windowAllClosed)
          app.on("activate", activate)
        }

        return restoreWindows()
      },
    })
  }),
)

// Storage opens after the entry module has set userData and before the renderer loads, so window
// teardown can clear a window's persisted state and every renderer request finds it ready.
const platform = Layer.mergeAll(
  DesktopLogging.layer,
  Shutdown.layer,
  DesktopStorage.layer.pipe(Layer.provide(DesktopLogging.layer)),
)

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    // Decide first-launch state before the storage layer creates drafts.sqlite, which would
    // otherwise read as evidence of an earlier launch on a fresh install.
    yield* initializeFirstLaunchOnboarding(app.getPath("userData"))
    marks.onboarding = Date.now()

    return runtime.pipe(Layer.provideMerge(platform))
  }),
)
