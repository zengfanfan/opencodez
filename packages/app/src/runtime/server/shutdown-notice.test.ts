import { expect, test } from "bun:test"
import { shouldNotifyServerClosed } from "./shutdown-notice"

test("only other clients are notified of an intentional server shutdown", () => {
  expect(shouldNotifyServerClosed("closed", true)).toBe(false)
  expect(shouldNotifyServerClosed("closed", false)).toBe(true)
  expect(shouldNotifyServerClosed("reconnecting", false)).toBe(false)
})
