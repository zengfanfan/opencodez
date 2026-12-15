import { expect, test } from "bun:test"
import { browserDraftNamespace } from "@/runtime/platform/web"
import { startBrowserLogin, supportsBrowserLogin, takeTicket } from "./browser-auth"

test("approval stays on the document's exact origin and requires HTTPS outside loopback", async () => {
  const local = "http://127.0.0.1:3084"
  expect(supportsBrowserLogin(local, local)).toBe(true)
  expect(supportsBrowserLogin("http://localhost:3084", local)).toBe(false)
  expect(supportsBrowserLogin("https://example.test", "https://example.test")).toBe(true)
  expect(supportsBrowserLogin("http://example.test", "http://example.test")).toBe(false)
  expect(await startBrowserLogin("http://127.0.0.1:28895", local, "do-not-exchange")).toBeUndefined()
})

test("consuming a ticket removes even a malformed fragment and retains the original conversation", () => {
  const cleared: string[] = []

  const read = (hash: string) =>
    takeTicket(new URL("http://127.0.0.1/session/1?foo=1#" + hash), (path) => cleared.push(path))

  expect(read("oc-ticket=abc_DEF-123")).toBe("abc_DEF-123")
  expect(read("oc-ticket=invalid&more")).toBe("")
  expect(read("anchor")).toBeUndefined()
  expect(cleared).toEqual(["/session/1?foo=1", "/session/1?foo=1"])
})

test("only the original authenticated service can reuse legacy browser drafts", () => {
  const saved = new Map<string, string>()

  const open = () => ({
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
  })

  const access = { instance: "first", authenticated: true, failedTicket: false }
  expect(browserDraftNamespace({ ...access, authenticated: false }, open)).toBe("signed-out-first")
  expect(saved.size).toBe(0)
  expect(browserDraftNamespace(access, open)).toBeUndefined()
  expect(browserDraftNamespace(undefined, open)).toBe("unverified")
  expect(browserDraftNamespace({ ...access, instance: "other" }, open)).toBe("other")
  expect(browserDraftNamespace(access, open)).toBeUndefined()
  expect(
    browserDraftNamespace(access, () => {
      throw new Error("blocked")
    }),
  ).toBe("first")
})
