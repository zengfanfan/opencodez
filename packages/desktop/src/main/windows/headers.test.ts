import { describe, expect, test } from "bun:test"
import { addRendererHeaders, documentPolicyHeader, isSidecarEventRequest, jsCallStacksDocumentPolicy } from "./headers"

test.each([
  ["http://127.0.0.1:4096/api/event?types=server.connected", "GET", true],
  ["http://127.0.0.1:4096/api/event", "OPTIONS", false],
  ["http://127.0.0.1:4096/api/info", "GET", false],
  ["http://127.0.0.1:4097/api/event", "GET", false],
  ["https://remote.example/api/event", "GET", false],
])("identifies only the local sidecar event stream %s %s", (url, method, expected) => {
  expect(isSidecarEventRequest("http://127.0.0.1:4096", url, method)).toBe(expected)
})

describe("renderer response headers", () => {
  test("keeps the server's exact allow-headers list so Chromium can reuse the cached preflight", () => {
    const headers = {
      "access-control-allow-origin": ["oc://renderer"],
      "access-control-allow-headers": ["authorization"],
      "access-control-max-age": ["86400"],
    }

    addRendererHeaders(headers, { document: false })
    expect(headers).toEqual({
      "access-control-allow-origin": ["*"],
      "access-control-allow-headers": ["authorization"],
      "access-control-max-age": ["86400"],
    })
  })

  test("fills CORS headers for servers that send none, naming authorization explicitly", () => {
    const headers = { "content-type": ["application/json"] }
    addRendererHeaders(headers, { document: false })
    expect(headers).toEqual({
      "content-type": ["application/json"],
      "Access-Control-Allow-Origin": ["*"],
      "Access-Control-Allow-Headers": ["*, authorization"],
      "Access-Control-Max-Age": ["7200"],
    })
  })

  test("adds the crash-report document policy only to renderer documents", () => {
    const document = {}
    addRendererHeaders(document, { document: true })
    expect(document[documentPolicyHeader]).toEqual([jsCallStacksDocumentPolicy])
    const asset = {}
    addRendererHeaders(asset, { document: false })
    expect(Object.keys(asset)).not.toContain(documentPolicyHeader)
  })
})
