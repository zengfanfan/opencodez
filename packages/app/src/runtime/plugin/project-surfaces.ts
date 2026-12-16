import type { Bridge, BridgeProjectPlugin, BridgeProjectScope } from "@opencode/plugin/gui/host"
import { createContext, createEffect, createSignal, onCleanup, useContext, type Accessor } from "solid-js"

export interface ProjectCommandItem {
  readonly command: string
  readonly label: string
  readonly menu?: "view"
  readonly plugin: BridgeProjectPlugin
  readonly run: () => void
}

interface Surface {
  readonly scope: BridgeProjectScope
  readonly disabled: Accessor<ReadonlySet<string> | undefined>
  readonly commands: Accessor<readonly ProjectCommandItem[]>
  readonly views: Accessor<readonly BridgeProjectPlugin[]>
}

export function createProjectSurfaces(bridge: Bridge["projectPlugin"]) {
  const surfaces = new Set<Surface>()
  const [active, setActive] = createSignal<Surface>()
  const commands = () => active()?.commands() ?? []

  createEffect(() =>
    bridge?.menus({
      scope: active()?.scope,
      views: active()?.views().slice(0, 64) ?? [],
      items: commands()
        .filter((item) => item.menu)
        .slice(0, 64)
        .map((item) => ({ command: item.command, label: item.label, plugin: item.plugin })),
    }),
  )
  onCleanup(() => bridge?.menus({ views: [], items: [] }))

  return {
    commands,
    // Window-wide plugin contributions follow the focused project in this window.
    allows(id: string) {
      const current = active()

      return !current || current.disabled()?.has(id) === false
    },
    register(surface: Surface) {
      return {
        show: () => {
          surfaces.add(surface)
          setActive(surface)
        },
        focus: () => surfaces.has(surface) && setActive(surface),
        active: () => active() === surface,
        release: () => {
          surfaces.delete(surface)

          if (active() === surface) setActive([...surfaces].at(-1))
        },
      }
    },
  }
}

const Context = createContext<ReturnType<typeof createProjectSurfaces>>()

export const ProjectSurfacesProvider = Context.Provider

export const useProjectSurfaces = () => useContext(Context)
