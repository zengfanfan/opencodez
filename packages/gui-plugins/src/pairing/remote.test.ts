import { expect, test } from "bun:test"
import { localAddress, remoteAddress } from "./remote"

test.each([
  [
    "the tunnel among the server's own addresses",
    [
      "http://127.0.0.1:49374",
      "http://192.168.10.248:49374",
      "http://100.87.251.43:49374",
      "https://cbf8424f2044b16d.vcybm3xt4hhu.opentunnel.xyz",
    ],
    "https://cbf8424f2044b16d.vcybm3xt4hhu.opentunnel.xyz",
  ],
  ["nothing while the tunnel is off or still connecting", ["http://127.0.0.1:49374", "http://192.168.10.248:49374"], undefined],
  ["nothing from a malformed address", ["not a url"], undefined],
])("remote address: %s", (_, urls, expected) => {
  expect(remoteAddress(urls)).toBe(expected)
})

test("local pairing only uses the desktop server's loopback origin", () => {
  expect(localAddress("http://127.0.0.1:3084/")).toBe("http://127.0.0.1:3084")
  expect(localAddress("http://[::1]:3084/")).toBe("http://[::1]:3084")
  expect(localAddress("http://localhost:3084/")).toBe("http://localhost:3084")
  expect(localAddress("http://192.168.0.1:3084")).toBeUndefined()
  expect(localAddress("http://localhost.example.com")).toBeUndefined()
  expect(localAddress("https://pair.example")).toBeUndefined()
  expect(localAddress(undefined)).toBeUndefined()
})
