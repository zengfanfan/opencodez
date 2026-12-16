import { expect, test } from "bun:test"
import { Option } from "effect"
import { decodeProjectViewMessage } from "./project-frame"
import {
  initialProjectBundles,
  projectBundleViews,
  transitionProjectBundles,
  type ProjectBundle,
} from "./project-plugins-machine"

function view(id: string, revision: string): ProjectBundle {
  return { id, bundle: { code: "", revision, options: {}, format: "project-view" } }
}

test("project refresh removes revoked views immediately and keeps another view at its existing revision", () => {
  const first = transitionProjectBundles(initialProjectBundles, { type: "refresh" })
  const a = view("a", "one")
  const b = view("b", "one")
  const ready = transitionProjectBundles(first, { type: "loaded", attempt: 1, views: [a, b] })
  const second = transitionProjectBundles(ready, { type: "refresh" })
  const revoked = transitionProjectBundles(second, { type: "listed", attempt: 2, ids: new Set(["b"]) })
  expect(projectBundleViews(revoked)).toEqual([b])
  expect(transitionProjectBundles(revoked, { type: "loaded", attempt: 1, views: [a] })).toBe(revoked)
  const result = transitionProjectBundles(revoked, { type: "loaded", attempt: 2, views: [view("b", "one")] })
  expect(projectBundleViews(result)[0]).toBe(b)
  const disconnected = transitionProjectBundles(result, { type: "disconnected" })
  expect(projectBundleViews(disconnected)).toEqual([])
  const disposed = transitionProjectBundles(disconnected, { type: "disposed" })
  expect(transitionProjectBundles(disposed, { type: "loaded", attempt: 2, views: [b] })).toBe(disposed)
})

test("project plugin frame can register a command but cannot send arbitrary native commands or options", () => {
  const decode = (value: Record<string, string | number>) => Option.getOrUndefined(decodeProjectViewMessage(value))
  expect(decode({ type: "registered", id: "inspect", label: "Inspect", menu: "view" })).toEqual({
    type: "registered",
    id: "inspect",
    label: "Inspect",
    menu: "view",
  })
  expect(decode({ type: "registered", id: "inspect", label: "Inspect", menu: "file" })).toBeUndefined()
  expect(decode({ type: "command", id: "inspect" })).toBeUndefined()
  expect(decode({ type: "notify", request: -1, title: "Inspect" })).toBeUndefined()
  expect(decode({ type: "notify", request: 1, title: "Inspect", project: "B" })).toEqual({
    type: "notify",
    request: 1,
    title: "Inspect",
    body: undefined,
  })
})
