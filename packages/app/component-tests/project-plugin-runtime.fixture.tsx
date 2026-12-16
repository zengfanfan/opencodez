import { OpenCode, type OpenCodeEvent } from "@opencode/client/promise"
import type { Bridge } from "@opencode/plugin/gui/host"
import { createRoot, createSignal } from "solid-js"
import { createProjectRegion, type ProjectPluginServer } from "../src/runtime/plugin/project-region-host"
import { createProjectSurfaces } from "../src/runtime/plugin/project-surfaces"

export function mountProjectPluginRuntime() {
  return createRoot((dispose) => {
    const container = document.createElement("div")
    const a = document.createElement("div")
    const b = document.createElement("div")
    a.dataset.testid = "project-A"
    b.dataset.testid = "project-B"
    container.append(a, b)
    document.body.append(container)

    const [connected, setConnected] = createSignal(true)
    let fail = false
    const enabled = new Set(["A", "B"])
    const updates = new Set<(event: Extract<OpenCodeEvent, { type: "plugin.updated" }>) => void>()

    const api = OpenCode.make({
      baseUrl: "http://localhost",
      fetch: Object.assign(
        async (request: RequestInfo | URL) => {
          const url = new URL(request instanceof Request ? request.url : request)
          const directory = url.searchParams.get("location[directory]") ?? "/"
          const project = directory.slice(1)
          const location = { directory }

          if (fail) return new Response(null, { status: 500 })

          if (!enabled.has(project)) {
            const disabled = { id: "usage", source: { type: "package", target: "usage" }, state: { status: "disabled" }, features: {} }

            return Response.json({ location, data: [disabled] })
          }

          if (url.pathname === "/api/plugin")
            return Response.json({
              location,
              data: [
                {
                  id: "inspect",
                  source: { type: "package", target: "fixture-plugin" },
                  state: { status: "active" },
                  features: { projectGui: true },
                },
              ],
            })

          if (url.pathname === "/api/plugin/gui")
            return Response.json({
              location,
              data: {
                code: `
            const api = window.opencodeProject;
            const count = document.createElement("p");
            count.textContent = api.options.name + ":0";
            let clicks = 0;
            document.body.style.color = "rgb(77, 88, 99)";
            document.body.append(count);
            api.register({id:"inspect", label:api.options.name, menu:"view"},
              () => count.textContent = api.options.name + ":" + ++clicks);
          `,
                format: "project-view",
                options: { name: project },
                revision: project,
              },
            })
          throw new Error(`Unexpected endpoint ${url.pathname}`)
        },
        { preconnect() {} },
      ),
    })

    const server: ProjectPluginServer = {
      api,
      connection: { status: () => connected() ? "connected" : "reconnecting", attempt: () => 1 },
      event: {
        on: (_, listen) => {
          updates.add(listen)

          return () => updates.delete(listen)
        },
      },
    }

    const bridge: NonNullable<Bridge["projectPlugin"]> = { menus() {}, notify: async () => false }
    const surfaces = createProjectSurfaces(bridge)
    const regionA = createProjectRegion({ directory: "/A", projectID: "A", bridge }, server, surfaces)
    const regionB = createProjectRegion({ directory: "/B", projectID: "B", bridge }, server, surfaces)
    regionA.mount(a)
    let releaseB = regionB.mount(b)

    return {
      parkB: () => releaseB(),
      returnB: () => {
        releaseB = regionB.mount(b)
      },
      focusA: regionA.focus,
      focusB: regionB.focus,
      usageDisabled: () => !surfaces.allows("usage"),
      connect: (value: boolean) => setConnected(value),
      failListing: (value: boolean) => {
        fail = value

        for (const update of updates)
          update({ type: "plugin.updated", id: "evt_retry", created: 0, location: { directory: "/B" }, data: {} })
      },
      disableA: () => {
        enabled.delete("A")

        for (const update of updates)
          update({ type: "plugin.updated", id: "evt_fixture", created: 0, location: { directory: "/A" }, data: {} })
      },
      commands: () => surfaces.commands().map((entry) => entry.label),
      run: () => surfaces.commands()[0]?.run(),
      unmount: () => {
        dispose()
        container.remove()
      },
    }
  })
}
