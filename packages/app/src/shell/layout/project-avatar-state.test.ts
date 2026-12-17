import { expect, test } from "bun:test"
import { sessionStatus } from "./project-avatar-state"

test("a busy row is protected before metadata loads and becomes idle when work finishes", () => {
  let running = true
  const session = {
    family: () => [],
    get: () => undefined,
    list: () => [],
    status: () => (running ? "running" : "idle"),
    permission: { list: () => [] },
    form: { list: () => [] },
    pending: { list: () => [] },
  }
  const ctx = {
    data: { session },
    notification: { session: { unread: () => false } },
  } as unknown as Parameters<typeof sessionStatus>[0]
  const status = () => sessionStatus(ctx, "unloaded", { root: true, autoApprove: false })
  expect(status()).toBe("running")
  running = false
  expect(status()).toBe("idle")
})
