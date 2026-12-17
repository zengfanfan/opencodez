import { expect, test } from "bun:test"
import { transition, view, type State } from "./go-status-machine"

test("refresh supersedes a retry after an account change, including late errors", () => {
  const old: State = { type: "ready", value: { generation: "one", status: "unavailable" } }
  const attempt = Symbol()
  const retry = transition(old, { type: "retry", attempt })
  expect(retry).toEqual({ type: "loading", attempt, generation: "one" })
  expect(view(retry)).toEqual({ status: "checking", retry: false })
  expect(transition(retry, { type: "retry", attempt: Symbol() })).toBe(retry)
  const fresh = Symbol()
  const next = transition(retry, { type: "refresh", attempt: fresh })
  const ready = transition(next, {
    type: "loaded",
    attempt: fresh,
    value: { generation: "two", status: "unauthorized" },
  })
  expect(view(ready)).toMatchObject({ status: "unauthorized", retry: true })
  expect(transition(next, { type: "failed", attempt, unsupported: false })).toBe(next)
  expect(transition(ready, { type: "loaded", attempt, value: old.value })).toBe(ready)
  expect(transition(ready, { type: "retry", attempt })).toMatchObject({ generation: "two" })
})

test("unsupported and disconnected servers stay silent, transport failures retry a GET", () => {
  const attempt = Symbol()
  const pending: State = { type: "loading", attempt }
  const old = transition(pending, { type: "failed", attempt, unsupported: true })
  expect(view(old)).toBeUndefined()
  const offline = transition(pending, { type: "failed", attempt, unsupported: false })
  expect(transition(offline, { type: "retry", attempt })).toEqual(pending)
  const disconnected: State = { type: "ready", value: { status: "disconnected", generation: "none" } }
  expect(view(disconnected)).toBeUndefined()
  expect(transition(disconnected, { type: "retry", attempt })).toBe(disconnected)
  const closed = transition(pending, { type: "disposed" })
  expect(transition(closed, { type: "loaded", attempt, value: disconnected.value })).toBe(closed)
})

test("stale lists preserve the last successful check and storage warning", () => {
  const value = { status: "stale", generation: "one", confirmedAt: 1234, storageError: true } as const
  expect(view({ type: "ready", value })).toEqual({
    status: "stale",
    confirmedAt: 1234,
    storageError: true,
    retry: true,
  })
})
