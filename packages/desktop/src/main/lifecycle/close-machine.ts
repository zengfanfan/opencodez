import type { stopDesktopService } from "../service/close-control"

export type StopResult = Awaited<ReturnType<typeof stopDesktopService>>

export type Choice = "background" | "quit" | "cancel"

type Request = { readonly kind: "window"; readonly id: number } | { readonly kind: "quit" | "force" }

type Tasks = { readonly queued: readonly Request[]; readonly attempt: number }

export type State = Tasks &
  (
    | { readonly status: "ready"; readonly background: boolean; readonly suspended: boolean }
    | { readonly status: "closing"; readonly window: number; readonly remaining: readonly number[]; readonly background: boolean }
    | {
        readonly status: "checking" | "asking" | "stopping"
        readonly parent?: number
        readonly windows: readonly number[]
        readonly background: boolean
      }
    | { readonly status: "committed" }
  )

export type Event =
  | { readonly type: "requested"; readonly request: Request }
  | { readonly type: "next"; readonly windows: readonly number[]; readonly parent?: number }
  | { readonly type: "window.finished"; readonly id: number; readonly closed: boolean }
  | { readonly type: "service.checked"; readonly attempt: number; readonly result: StopResult }
  | { readonly type: "choice.made"; readonly attempt: number; readonly choice: Choice; readonly tray: boolean }
  | { readonly type: "show" }

export type Command =
  | { readonly type: "next" | "quit" | "report-failure" | "open" }
  | { readonly type: "close"; readonly id: number }
  | { readonly type: "suspend-service"; readonly suspended: boolean }
  | { readonly type: "check"; readonly attempt: number; readonly mode: "idle" | "force" }
  | { readonly type: "ask"; readonly attempt: number; readonly parent?: number; readonly result: StopResult }

type Transition = { readonly state: State; readonly commands: readonly Command[] }

export const initialCloseState = (): State => ({
  status: "ready",
  background: false,
  suspended: false,
  queued: [],
  attempt: 0,
})

export function transitionClose(state: State, event: Event): Transition {
  if (state.status === "committed") return next(state)

  if (event.type === "show") {
    if (state.status !== "ready") return next(state)

    return next({ ...state, background: false, suspended: false }, [
      ...(state.suspended ? [{ type: "suspend-service", suspended: false } as const] : []),
      { type: "open" },
    ])
  }

  if (event.type === "requested") {
    const request = event.request

    if (state.status === "checking" || state.status === "asking" || state.status === "stopping") return next(state)

    if (state.status === "closing" && request.kind === "window" && request.id === state.window) return next(state)

    if (state.queued.some((item) => sameRequest(item, request))) return next(state)

    return next({ ...state, queued: [...state.queued, request] }, state.status === "ready" ? [{ type: "next" }] : [])
  }

  if (event.type === "next" && state.status === "ready") {
    const [request, ...queued] = state.queued

    if (!request) return next(state)
    const pending = { ...state, queued }

    if (request.kind === "window") {
      if (!event.windows.includes(request.id)) return next(pending, [{ type: "next" }])

      if (event.windows.length > 1) return close(pending, [request.id], false)
    }

    const mode = request.kind === "force" ? "force" : "idle"
    const parent = request.kind === "window" ? request.id : event.parent
    const windows = request.kind === "window" ? [request.id] : event.windows

    return check(pending, mode, { parent, windows })
  }

  if (event.type === "window.finished" && state.status === "closing" && state.window === event.id) {
    if (event.closed && state.remaining.length) return close(state, state.remaining, state.background)

    return ready(state, event.closed && state.background)
  }

  if (event.type === "service.checked" && state.attempt === event.attempt) {
    if (state.status !== "checking" && state.status !== "stopping") return next(state)

    if (event.result.status === "stopped")
      return next({ status: "committed", attempt: state.attempt, queued: [] }, [{ type: "quit" }])

    if (event.result.status === "pending")
      return next({ ...state, status: "ready", suspended: true, queued: [] }, [{ type: "report-failure" }])

    if (state.status === "checking")
      return next({ ...state, status: "asking" }, [
        { type: "ask", attempt: state.attempt, parent: state.parent, result: event.result },
      ])

    return next({ ...state, status: "ready", suspended: false, queued: [] }, [
      { type: "suspend-service", suspended: false },
      { type: "report-failure" },
    ])
  }

  if (event.type === "choice.made" && state.status === "asking" && state.attempt === event.attempt) {
    if (event.choice === "quit") return check(state, "force", state)

    if (event.choice === "background" && event.tray && state.windows.length) return close(state, state.windows, true, true)

    return ready({ ...state, queued: [] }, state.background, true)
  }

  return next(state)
}

function sameRequest(a: Request, b: Request) {
  return a.kind === "window" ? b.kind === "window" && a.id === b.id : a.kind === b.kind
}

function check(
  state: Tasks & { readonly background: boolean },
  mode: "idle" | "force",
  target: { readonly parent?: number; readonly windows: readonly number[] },
) {
  const attempt = state.attempt + 1

  return next(
    { ...target, status: mode === "force" ? "stopping" : "checking", queued: [], attempt, background: state.background },
    [{ type: "suspend-service", suspended: true }, { type: "check", attempt, mode }],
  )
}

function close(state: Tasks, windows: readonly number[], background: boolean, resumeService = false) {
  const [window, ...remaining] = windows

  if (window === undefined) return ready(state, background, resumeService)

  return next({ ...state, status: "closing", window, remaining, background }, [
    ...(resumeService ? [{ type: "suspend-service", suspended: false } as const] : []),
    { type: "close", id: window },
  ])
}

function ready(state: Tasks, background: boolean, resumeService = false) {
  return next({ status: "ready", background, suspended: false, queued: state.queued, attempt: state.attempt }, [
    ...(resumeService ? [{ type: "suspend-service", suspended: false } as const] : []),
    ...(state.queued.length ? [{ type: "next" } as const] : []),
  ])
}

function next(state: State, commands: readonly Command[] = []): Transition {
  return { state, commands }
}
