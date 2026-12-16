import { expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { createProjectSurfaces } from "./project-surfaces"

test("window plugins follow project focus independently in each window", () => {
  createRoot((dispose) => {
    const first = createProjectSurfaces(undefined)
    const second = createProjectSurfaces(undefined)

    const project = (id: string, disabled: string[]) => ({
      scope: { directory: "/" + id, projectID: id, lease: id },
      disabled: () => new Set(disabled),
      commands: () => [],
      views: () => [],
    })

    const a = first.register(project("a", ["usage"]))
    const b = first.register(project("b", []))
    const other = second.register(project("a", ["usage"]))

    const loading = first.register({ ...project("loading", []), disabled: () => undefined })
    loading.show()
    expect(first.allows("usage")).toBe(false)
    loading.release()
    a.show()
    other.show()
    b.show()
    expect(first.allows("usage")).toBe(true)
    expect(second.allows("usage")).toBe(false)
    a.focus()
    expect(first.allows("usage")).toBe(false)
    a.release()
    a.focus()
    expect(first.allows("usage")).toBe(true)
    b.release()
    expect(first.allows("usage")).toBe(true)
    dispose()
  })
})
