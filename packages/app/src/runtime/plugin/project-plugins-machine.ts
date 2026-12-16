import type { PluginGuiBundle } from "@opencode/client/promise"

export interface ProjectBundle {
  readonly id: string
  readonly bundle: PluginGuiBundle
}

export type ProjectBundles =
  | { readonly type: "idle"; readonly attempt: number; readonly views: readonly ProjectBundle[] }
  | { readonly type: "reading"; readonly attempt: number; readonly views: readonly ProjectBundle[] }
  | { readonly type: "disposed" }

type ProjectBundlesEvent =
  | { readonly type: "refresh" }
  | { readonly type: "listed"; readonly attempt: number; readonly ids: ReadonlySet<string> }
  | { readonly type: "loaded"; readonly attempt: number; readonly views: readonly ProjectBundle[] }
  | { readonly type: "failed"; readonly attempt: number }
  | { readonly type: "disconnected" }
  | { readonly type: "disposed" }

const noViews: readonly ProjectBundle[] = []

export const initialProjectBundles = { type: "idle", attempt: 0, views: noViews } as const satisfies ProjectBundles

export function projectBundleViews(state: ProjectBundles): readonly ProjectBundle[] {
  return state.type === "disposed" ? noViews : state.views
}

export function transitionProjectBundles(state: ProjectBundles, event: ProjectBundlesEvent): ProjectBundles {
  if (state.type === "disposed") return state

  if (event.type === "disposed") return { type: "disposed" }

  if (event.type === "disconnected") return { type: "idle", attempt: state.attempt + 1, views: noViews }

  if (event.type === "refresh") return { type: "reading", attempt: state.attempt + 1, views: state.views }

  if (state.type !== "reading" || event.attempt !== state.attempt) return state

  if (event.type === "listed") return { ...state, views: state.views.filter((view) => event.ids.has(view.id)) }

  if (event.type === "failed") return { type: "idle", attempt: state.attempt, views: noViews }

  const existing = new Map(state.views.map((view) => [view.id, view]))

  return {
    type: "idle",
    attempt: state.attempt,
    // Refetches do not restart unchanged project instances.
    views: event.views.map((view) => {
      const current = existing.get(view.id)

      return current?.bundle.revision === view.bundle.revision ? current : view
    }),
  }
}
