import type { WebContents } from "electron"

type LoadSource = "did-fail-load" | "did-fail-provisional-load"

export type RendererFailure =
  | {
      readonly type: "load.failed"
      readonly source: LoadSource
      readonly url: string
      readonly code: number
      readonly description: string
      readonly isMainFrame: boolean
    }
  | {
      readonly type: "process.gone"
      readonly reason: Electron.RenderProcessGoneDetails["reason"]
      readonly exitCode: number
    }

export function isActionableLoadFailure(event: { readonly isMainFrame: boolean; readonly code: number }) {
  // Chromium reports an aborted navigation (a redirect or a newer load) as a failed load.
  return event.isMainFrame && event.code !== -3
}

export function watchRendererFailures(contents: WebContents, report: (event: RendererFailure) => void) {
  const loadFailed =
    (source: LoadSource) =>
    (_event: Electron.Event, code: number, description: string, url: string, isMainFrame: boolean) =>
      report({ type: "load.failed", source, code, description, url, isMainFrame })

  const failed = loadFailed("did-fail-load")
  const provisional = loadFailed("did-fail-provisional-load")

  const gone = (_event: Electron.Event, details: Electron.RenderProcessGoneDetails) =>
    report({ type: "process.gone", reason: details.reason, exitCode: details.exitCode })

  contents.on("did-fail-load", failed)
  contents.on("did-fail-provisional-load", provisional)
  contents.on("render-process-gone", gone)

  return () => {
    contents.off("did-fail-load", failed)
    contents.off("did-fail-provisional-load", provisional)
    contents.off("render-process-gone", gone)
  }
}

/** Keep one actionable incident until the first window is adopted. A crash takes priority over a load error. */
export function createEarlyRecoveryBuffer() {
  let pending: RendererFailure | undefined

  return {
    record(event: RendererFailure) {
      if (pending?.type === "process.gone") return

      if (event.type === "process.gone" || (!pending && isActionableLoadFailure(event))) pending = event
    },
    loaded() {
      pending = undefined
    },
    take() {
      const failure = pending
      pending = undefined

      return failure
    },
  }
}
