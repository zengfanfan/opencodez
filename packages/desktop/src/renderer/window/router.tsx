import { createMemoryHistory, MemoryRouter, type BaseRouterProps } from "@solidjs/router"
import { onCleanup } from "solid-js"
import { api } from "../api"
import { getLastActiveUrl, setLastActiveUrl } from "./route-storage"

export function DesktopMemoryRouter(props: BaseRouterProps & { windowID: string }) {
  const history = createMemoryHistory()
  const initialUrl = getLastActiveUrl(props.windowID)

  if (initialUrl !== "/") history.set({ value: initialUrl, replace: true, scroll: false })

  // Memory routes never reach webContents.getURL(). Keep query strings and fragments in the renderer.
  const publish = (value: string) => {
    const path = value.split(/[?#]/, 1)[0]

    api.menuRouteChanged(path && path.length <= 512 ? path : "/")
  }

  publish(initialUrl)
  onCleanup(
    history.listen((value) => {
      setLastActiveUrl(props.windowID, value)
      publish(value)
    }),
  )

  return <MemoryRouter {...props} history={history} />
}
