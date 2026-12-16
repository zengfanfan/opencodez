import { expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { createPluginSwitches } from "./plugin-switch"

test("rapid clicks update immediately and leaving settings flushes the last value per plugin", async () => {
  const writes: boolean[] = []

  const write = async (value: boolean) => {
    writes.push(value)
  }

  const saves = createRoot((dispose) => {
    const switches = createPluginSwitches(() => true)
    const requests = [switches.save("other", false, write)]

    for (const enabled of [false, true, false, true]) {
      requests.push(switches.save("plugin", enabled, write))
      expect(switches.pending("plugin")).toBe(enabled)
    }

    expect(writes).toEqual([])
    dispose()

    return requests
  })

  await Promise.all(saves)
  expect(writes).toEqual([false, true])
})

test("a click during a save waits for the previous request and rolls back on failure", async () => {
  const { switches, dispose } = createRoot((dispose) => ({ switches: createPluginSwitches(() => false), dispose }))
  const started = Promise.withResolvers<void>()
  const first = Promise.withResolvers<void>()
  const writes: boolean[] = []

  const write = async (value: boolean) => {
    writes.push(value)
    started.resolve()

    if (!value) return first.promise
    throw new Error("save failed")
  }

  const saving = switches.save("plugin", false, write)
  await started.promise
  await switches.save("plugin", true, write)
  expect(switches.pending("plugin")).toBe(true)
  expect(writes).toEqual([false])
  first.resolve()
  await expect(saving).rejects.toThrow("save failed")
  expect(writes).toEqual([false, true])
  expect(switches.pending("plugin")).toBeUndefined()
  dispose()
})
