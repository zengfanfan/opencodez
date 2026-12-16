import { createEffect, createSignal, onCleanup } from "solid-js"
import { EXTENSION_LOAD_TIMEOUT_MS } from "./extension-load-machine"

interface Change {
  enabled: boolean
  writing: boolean
  flush?: () => void
  acknowledged?: ReturnType<typeof setTimeout>
  timer?: ReturnType<typeof setTimeout>
}

// One writer per plugin and scope. A refresh may still report the previous
// value after the config write resolves, so keep the intent until acknowledged.
export function createPluginSwitches(read: (key: string) => boolean | undefined) {
  const [pending, setPending] = createSignal(new Map<string, Change>())
  let disposed = false

  function finish(key: string, change: Change) {
    clearTimeout(change.acknowledged)
    clearTimeout(change.timer)
    setPending((entries) => {
      const next = new Map(entries)
      next.delete(key)

      return next
    })
  }

  createEffect(() => {
    for (const [key, change] of pending()) {
      if (change.writing) continue

      // Desktop and server publish separately. A first match can still be
      // followed by an older snapshot, so wait for a stable acknowledgement.
      if (read(key) !== change.enabled) {
        clearTimeout(change.acknowledged)
        change.acknowledged = undefined
        continue
      }

      change.acknowledged ??= setTimeout(() => finish(key, change), 500)
    }
  })
  onCleanup(() => {
    disposed = true

    for (const change of pending().values()) {
      clearTimeout(change.timer)
      clearTimeout(change.acknowledged)
      change.flush?.()
    }
  })

  async function save(key: string, enabled: boolean, write: (value: boolean) => Promise<void>) {
    const previous = pending().get(key)
    const change: Change = previous ?? { enabled, writing: false }
    clearTimeout(change.timer)
    clearTimeout(change.acknowledged)
    change.acknowledged = undefined
    change.enabled = enabled
    const running = change.writing
    change.writing = true
    setPending((entries) => new Map(entries).set(key, change))

    // Collapse a burst into one write, while updating the control on every click.
    if (running) {
      if (change.flush) change.timer = setTimeout(change.flush, 180)

      return
    }

    await new Promise<void>((resolve) => {
      change.flush = resolve
      change.timer = setTimeout(resolve, 180)
    })
    change.flush = undefined

    for (;;) {
      const target = change.enabled

      try {
        await write(target)
      } catch (error) {
        if (target !== change.enabled) continue
        finish(key, change)
        throw error
      }

      if (target !== change.enabled) continue

      if (disposed) return
      change.writing = false
      // A missed event must not permanently hide later external edits.
      change.timer = setTimeout(() => finish(key, change), EXTENSION_LOAD_TIMEOUT_MS)
      setPending((entries) => new Map(entries))

      return
    }
  }

  return { pending: (key: string) => pending().get(key)?.enabled, save }
}
