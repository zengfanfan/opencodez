import { createMemo, createSignal, onCleanup, onMount, Show, type ParentProps } from "solid-js"
import { usePlatform } from "@/runtime/platform/platform"
import { useServerSDK } from "@/runtime/server/client"
import { ServerConnection } from "@/runtime/server/registry"
import { useWorkspaceLocation } from "@/workspaces/location"
import { tabKey, useTabs, type Tab } from "@/shell/tabs/tabs"
import { useProjectSurfaces } from "./project-surfaces"
import { createProjectRegion, type ProjectPluginTarget } from "./project-region-host"

type Target = ProjectPluginTarget & { tab?: Tab }

/** Mounted only in a real project surface on the app's own desktop server. */
export function ProjectPluginRegion(props: ParentProps<{ tab?: Tab }>) {
  const platform = usePlatform()
  const server = useServerSDK()
  const location = useWorkspaceLocation()
  const tabs = useTabs()
  const surfaces = useProjectSurfaces()

  const target = createMemo<Target | undefined>(
    () => {
      const current = location().current
      const bridge = platform.plugins?.projectPlugin

      if (!current || !bridge || platform.platform !== "desktop" || !ServerConnection.builtin(server.server)) return

      return { directory: current.directory, projectID: current.project.id, bridge, tab: props.tab }
    },
    undefined,
    {
      equals: (a, b) =>
        a?.directory === b?.directory &&
        a?.projectID === b?.projectID &&
        a?.bridge === b?.bridge &&
        (a?.tab ? tabKey(a.tab) : undefined) === (b?.tab ? tabKey(b.tab) : undefined),
    },
  )

  const [focus, setFocus] = createSignal<VoidFunction>()

  return (
    <div class="contents" onFocusIn={() => focus()?.()} onPointerDown={() => focus()?.()}>
      <Show when={target()} keyed>
        {(target) => {
          const factory = () => createProjectRegion(target, server, surfaces)

          const cached = target.tab
            ? tabs.state(target.tab, `project-plugins:${target.projectID}:${target.directory}`, factory)
            : factory()

          return (
            <div
              class="contents"
              ref={(anchor) =>
                onMount(() => {
                  onCleanup(cached.mount(anchor))
                  setFocus(() => cached.focus)
                  onCleanup(() => setFocus((current) => (current === cached.focus ? undefined : current)))
                })
              }
            />
          )
        }}
      </Show>
      {props.children}
    </div>
  )
}
