import { createContext, onCleanup, useContext } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import type { Bridge, BridgeMenubarItem } from "@opencode/plugin/gui/host"
import type { ProjectCommandItem } from "./project-surfaces"

/** MenubarItem contributions from main plugins, for the in-app menu on Windows and Linux. */
export function createMenubarItems(
  bridge: Bridge | undefined,
  projects: () => readonly ProjectCommandItem[] = () => [],
) {
  const [state, setState] = createStore<{ items: BridgeMenubarItem[] }>({ items: [] })

  if (bridge)
    onCleanup(
      bridge.on((message) => {
        if (message.type === "menubarItems") setState("items", reconcile([...message.items], { key: "id" }))
      }),
    )

  return {
    items: () => [
      ...state.items,
      ...projects().flatMap((entry) =>
        entry.menu
          ? [
              {
                menu: entry.menu,
                id: entry.command,
                label: entry.label,
                enabled: true,
              },
            ]
          : [],
      ),
    ],
    run: (id: string) => {
      if (!id.startsWith("project-plugin.")) return bridge?.runMenubarItem(id)
      projects()
        .find((entry) => entry.command === id)
        ?.run()
    },
  }
}

const MenubarItemsContext = createContext<ReturnType<typeof createMenubarItems>>()

export const MenubarItemsProvider = MenubarItemsContext.Provider

export function useMenubarItems() {
  return useContext(MenubarItemsContext)
}
