import { expect, test } from "bun:test"
import { OpenCode } from "@opencode/client"
import type { BridgeProjectMenuItem, BridgeProjectPlugin } from "@opencode/plugin/gui/host"
import { authorizeProjectPlugin, createProjectDesktop } from "./project-desktop"

const a = { directory: "/A", projectID: "A", id: "inspect", revision: "rev-A", lease: "lease-A" }

const b = { directory: "/B", projectID: "B", id: "inspect", revision: "rev-B", lease: "lease-B" }

const item = (plugin: BridgeProjectPlugin): BridgeProjectMenuItem => ({
  plugin,
  command: `project-plugin.${plugin.lease}.inspect`,
  label: "Inspect",
})

function fixture() {
  const open = new Set(["A", "B"])
  const entered = Promise.withResolvers<void>()
  let hold: Promise<void> | undefined

  const client = OpenCode.make({
    baseUrl: "http://localhost",
    async fetch(request) {
      const url = new URL(request instanceof Request ? request.url : request)
      const directory = url.searchParams.get("location[directory]") ?? "/"
      const projectID = directory.slice(1)
      const location = { directory, project: { id: projectID, directory, canonical: directory } }

      if (url.pathname === "/api/location") return Response.json(location)

      if (url.pathname === "/api/plugin")
        return Response.json({
          location,
          data: [
            {
              id: "inspect",
              state: { status: open.has(projectID) ? "active" : "disabled" },
              features: { projectGui: true },
            },
          ],
        })

      if (url.pathname === "/api/plugin/gui") {
        if (hold) {
          entered.resolve()
          await hold
        }

        return Response.json({ location, data: { format: "project-view", revision: `rev-${projectID}` } })
      }

      throw new Error(`Unexpected request: ${url.pathname}`)
    },
  })

  return {
    client,
    open,
    hold: (until: Promise<void>) => {
      hold = until
    },
    entered: entered.promise,
  }
}

test("a project action requires the location, active ID and revision the view loaded", async () => {
  const { client, open } = fixture()
  expect(await authorizeProjectPlugin(client, a)).toBe(true)
  expect(await authorizeProjectPlugin(client, { ...a, projectID: b.projectID })).toBe(false)
  expect(await authorizeProjectPlugin(client, { ...a, revision: b.revision })).toBe(false)
  open.delete("A")
  expect(await authorizeProjectPlugin(client, a)).toBe(false)
  expect(await authorizeProjectPlugin(client, b)).toBe(true)
})

test("a stale native menu and an in-flight notification cannot follow a different project", async () => {
  const { client, open, hold, entered } = fixture()
  const current = Promise.withResolvers<string>()
  const sent: string[] = []
  const closed: string[] = []
  let focused = 1

  const desktop = createProjectDesktop({
    client: () => client,
    focused: () => focused,
    publish: () => {},
    command: (_, id) => current.resolve(id),
    notify: (title) => {
      sent.push(title)

      return () => {
        closed.push(title)
      }
    },
  })

  await desktop.menus(1, { scope: a, views: [a], items: [item(a)] })
  await desktop.menus(2, { scope: b, views: [b], items: [item(b)] })
  const [stale] = desktop.entries()
  expect(stale?.id).toBe(item(a).command)
  expect(await desktop.notify(1, { plugin: a, title: "A" }, new AbortController().signal)).toBe(true)
  focused = 2
  expect(await desktop.notify(2, { plugin: b, title: "B" }, new AbortController().signal)).toBe(true)
  focused = 1
  const release = Promise.withResolvers<void>()
  hold(release.promise)
  const notify = desktop.notify(1, { plugin: a, title: "stale" }, new AbortController().signal)
  await entered
  open.delete("A")
  desktop.forget(1)
  focused = 2
  stale?.run()
  expect(stale?.enabled()).toBe(false)
  desktop.entries()[0]?.run()
  release.resolve()
  expect(await notify).toBe(false)
  expect(await current.promise).toBe(item(b).command)
  expect(sent).toEqual(["A", "B"])
  expect(closed).toEqual(["A"])
  desktop.forget(2)
  expect(closed).toEqual(["A", "B"])
})
