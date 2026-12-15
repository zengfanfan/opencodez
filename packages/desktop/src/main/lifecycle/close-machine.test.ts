import { describe, expect, test } from "bun:test"
import { initialCloseState, transitionClose, type Event } from "./close-machine"

function drive() {
  let state = initialCloseState()

  return {
    send(event: Event) {
      const next = transitionClose(state, event)
      state = next.state

      return next.commands
    },
    window(id: number) {
      return this.send({ type: "requested", request: { kind: "window", id } })
    },
    next(windows: readonly number[]) {
      return this.send({ type: "next", windows })
    },
    status: () => state.status,
  }
}

const busy = { status: "busy", clients: [{ kind: "tui" }] } as const

describe("closing Windows desktop windows", () => {
  test("serializes simultaneous window closes and checks only the last window", () => {
    const close = drive()
    expect(close.window(1)).toEqual([{ type: "next" }])
    expect(close.next([1, 2])).toEqual([{ type: "close", id: 1 }])
    expect(close.window(2)).toEqual([])
    expect(close.window(2)).toEqual([])
    expect(close.send({ type: "window.finished", id: 1 })).toEqual([{ type: "next" }])
    expect(close.next([2])).toEqual([
      { type: "hide", windows: [2] },
      { type: "suspend-service", suspended: true },
      { type: "check", attempt: 1, mode: "idle" },
    ])
    expect(close.send({ type: "service.checked", attempt: 1, result: { status: "stopped" } })).toEqual([{ type: "quit" }])
    expect(close.status()).toBe("committed")
    expect(close.window(2)).toEqual([])
  })

  test("keeps a window that vetoed closing in the live count", () => {
    const close = drive()
    close.window(1)
    close.next([1, 2])
    close.window(2)
    close.send({ type: "window.finished", id: 1 })
    expect(close.next([1, 2])).toEqual([{ type: "close", id: 2 }])
  })

  test("cancellation preserves the window and allows a fresh check with a new client list", () => {
    const close = drive()
    close.window(1)
    close.next([1])
    expect(close.send({ type: "service.checked", attempt: 1, result: busy })).toEqual([
      { type: "reveal", windows: [1], parent: 1 },
      { type: "ask", attempt: 1, parent: 1, result: busy },
    ])
    expect(close.window(1)).toEqual([])
    expect(close.send({ type: "choice.made", attempt: 1, choice: "cancel", tray: true })).toEqual([
      { type: "suspend-service", suspended: false },
      { type: "reveal", windows: [1], parent: 1 },
    ])
    expect(close.window(1)).toEqual([{ type: "next" }])
    expect(close.next([1])).toContainEqual({ type: "check", attempt: 2, mode: "idle" })
    expect(close.send({ type: "service.checked", attempt: 1, result: { status: "stopped" } })).toEqual([])
  })

  test.each([false, true])("hides the existing window only when the tray is available (tray = %j)", (tray) => {
    const close = drive()
    close.window(1)
    close.next([1])
    close.send({ type: "service.checked", attempt: 1, result: busy })
    const commands = close.send({ type: "choice.made", attempt: 1, choice: "background", tray })
    expect(commands).toEqual([
      { type: "suspend-service", suspended: false },
      tray ? { type: "hide", windows: [1] } : { type: "reveal", windows: [1], parent: 1 },
    ])
    expect(close.status()).toBe("ready")
    expect(close.send({ type: "show" })).toEqual([{ type: "open", restoreHidden: tray }])
  })

  test("an unsettled tray quit keeps the app open and a later explicit quit can retry", () => {
    const close = drive()
    close.send({ type: "requested", request: { kind: "force" } })
    expect(close.next([])).toContainEqual({ type: "check", attempt: 1, mode: "force" })
    expect(close.send({ type: "service.checked", attempt: 1, result: { status: "pending" } })).toEqual([
      { type: "report-failure" },
    ])
    expect(close.status()).toBe("ready")
    expect(close.send({ type: "show" })).toEqual([
      { type: "suspend-service", suspended: false },
      { type: "open", restoreHidden: false },
    ])
    close.send({ type: "requested", request: { kind: "force" } })
    expect(close.next([])).toContainEqual({ type: "check", attempt: 2, mode: "force" })
    expect(close.send({ type: "service.checked", attempt: 2, result: { status: "stopped" } })).toEqual([{ type: "quit" }])
  })

  test("an unsettled idle stop does not offer cancellation or release the service fence", () => {
    const close = drive()
    close.window(1)
    close.next([1])
    expect(close.send({ type: "service.checked", attempt: 1, result: { status: "pending" } })).toEqual([
      { type: "reveal", windows: [1], parent: 1 },
      { type: "report-failure" },
    ])
    expect(close.send({ type: "choice.made", attempt: 1, choice: "cancel", tray: true })).toEqual([])
  })

  test("hides the window again when the user confirms quit, then reveals it if stopping fails", () => {
    const close = drive()
    close.window(1)
    close.next([1])
    close.send({ type: "service.checked", attempt: 1, result: busy })
    expect(close.send({ type: "choice.made", attempt: 1, choice: "quit", tray: true })).toEqual([
      { type: "hide", windows: [1] },
      { type: "suspend-service", suspended: true },
      { type: "check", attempt: 2, mode: "force" },
    ])
    expect(close.send({ type: "service.checked", attempt: 2, result: { status: "unknown" } })).toEqual([
      { type: "suspend-service", suspended: false },
      { type: "reveal", windows: [1], parent: 1 },
      { type: "report-failure" },
    ])
  })
})
