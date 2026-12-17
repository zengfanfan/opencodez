import type { ExperimentalModelGoStatusOutput } from "@opencode/client/promise"

type Snapshot = ExperimentalModelGoStatusOutput["data"]

export type State =
  | { type: "hidden" }
  | { type: "loading"; attempt: symbol; generation?: string }
  | { type: "ready"; value: Snapshot }
  | { type: "failed" }
  | { type: "disposed" }

export type Event =
  | { type: "refresh"; attempt: symbol }
  | { type: "retry"; attempt: symbol }
  | { type: "loaded"; attempt: symbol; value: Snapshot }
  | { type: "failed"; attempt: symbol; unsupported: boolean }
  | { type: "disposed" }

export function transition(state: State, event: Event): State {
  if (state.type === "disposed") return state
  switch (event.type) {
    case "disposed":
      return { type: "disposed" }
    case "refresh":
      return { type: "loading", attempt: event.attempt }
    case "retry":
      if (state.type === "failed") return { type: "loading", attempt: event.attempt }
      if (state.type !== "ready" || !view(state)?.retry) return state
      return { type: "loading", attempt: event.attempt, generation: state.value.generation }
    case "loaded":
    case "failed":
      if (state.type !== "loading" || state.attempt !== event.attempt) return state
      if (event.type === "failed") return event.unsupported ? { type: "hidden" } : { type: "failed" }
      return { type: "ready", value: event.value }
  }
}

export function view(state: State) {
  if (state.type === "failed") return { status: "unavailable" as const, retry: true }
  if (state.type === "loading" && state.generation !== undefined) return { status: "checking" as const, retry: false }
  if (state.type !== "ready" || state.value.status === "disconnected") return
  const { status, confirmedAt, storageError } = state.value
  return { status, confirmedAt, storageError, retry: status !== "checking" }
}
