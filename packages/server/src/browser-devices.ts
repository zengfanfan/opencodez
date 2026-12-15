import { createHash, randomBytes, randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { Schema } from "effect"

const Device = Schema.Struct({
  id: Schema.String,
  digest: Schema.String,
  browser: Schema.String,
  lastUsed: Schema.Number,
  expires: Schema.Number,
})
const State = Schema.Struct({
  generation: Schema.String,
  instance: Schema.String,
  devices: Schema.Array(Device),
})
type State = typeof State.Type
const decode = Schema.decodeUnknownSync(Schema.fromJsonString(State))
const hash = (value: string) => createHash("sha256").update(value).digest("hex")

export function browserName(agent = "") {
  const browser = /Edg\//.test(agent)
    ? "Edge"
    : /Firefox\//.test(agent)
      ? "Firefox"
      : /Chrome\//.test(agent)
        ? "Chrome"
        : /Safari\//.test(agent)
          ? "Safari"
          : "Browser"
  const platform = /Android/.test(agent)
    ? "Android"
    : /iPhone|iPad/.test(agent)
      ? "iOS"
      : /Windows/.test(agent)
        ? "Windows"
        : /Macintosh/.test(agent)
          ? "macOS"
          : /Linux/.test(agent)
            ? "Linux"
            : ""
  return platform ? browser + " · " + platform : browser
}

// One writer per managed service. Persist only digests. Publish in memory only after atomic replacement.
export function browserDevices(file: string | undefined, password: string) {
  const generation = hash("browser-devices-v1:" + password)
  const previous = file && existsSync(file) ? decode(readFileSync(file, "utf8")) : undefined
  let state: State =
    previous?.generation === generation ? previous : { generation, instance: randomUUID(), devices: [] }
  let epoch = 0
  const connections = new Map<string, Set<() => void>>()
  function save(next: State) {
    if (file) {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
      const temp = file + "." + randomUUID() + ".tmp"
      writeFileSync(temp, JSON.stringify(next), { mode: 0o600, flag: "wx" })
      try {
        renameSync(temp, file)
      } finally {
        rmSync(temp, { force: true })
      }
    }
    state = next
  }
  if (!previous || previous.generation !== generation) save(state)

  function valid(token: string, now = Date.now()) {
    if (!token.startsWith("oc2_")) return false
    const digest = hash(token)
    const device = state.devices.find((entry) => entry.digest === digest)
    if (!device || device.expires <= now) return false
    // Keep ordinary API traffic off the disk.
    if (now - device.lastUsed >= 300_000)
      save({
        ...state,
        devices: state.devices.map((entry) => (entry === device ? { ...entry, lastUsed: now } : entry)),
      })
    return true
  }

  function close(match: (digest: string) => boolean) {
    for (const [digest, callbacks] of connections) {
      if (!match(digest)) continue
      connections.delete(digest)
      for (const fn of callbacks) fn()
    }
  }

  function revoke(id: string) {
    const removed = state.devices.filter((d) => id === "all" || d.id === id)
    if (id !== "all" && !removed.length) return false
    save({ ...state, devices: state.devices.filter((d) => !removed.includes(d)) })
    epoch++
    close((digest) => id === "all" || removed.some((d) => d.digest === digest))
    return true
  }

  return {
    epoch: () => epoch,
    instance: state.instance,
    valid,
    revoke,
    issue(browser: string, expires: number, now = Date.now()) {
      const token = "oc2_" + randomBytes(32).toString("base64url")
      const device = { id: randomUUID(), digest: hash(token), browser, lastUsed: now, expires }
      save({
        ...state,
        devices: [...state.devices.filter((d) => d.expires > now), device],
      })
      return token
    },
    list(now = Date.now()) {
      return {
        devices: state.devices
          .filter((d) => d.expires > now)
          .map(({ id, browser, lastUsed, expires }) => ({ id, browser, lastUsed, expires })),
      }
    },
    logout(token: string) {
      const digest = hash(token)
      const device = state.devices.find((entry) => entry.digest === digest)
      if (device) revoke(device.id)
    },
    track(token: string, disconnect: () => void) {
      const digest = hash(token)
      const expires = state.devices.find((entry) => entry.digest === digest)?.expires
      if (expires === undefined) {
        disconnect()
        return () => {}
      }
      const entries = connections.get(digest) ?? new Set<() => void>()
      connections.set(digest, entries)
      // A 30-day session exceeds the maximum timeout supported by Node timers.
      let timer: ReturnType<typeof setTimeout>
      const expire = () => {
        const remaining = expires - Date.now()
        if (remaining <= 0) return disconnect()
        timer = setTimeout(expire, Math.min(remaining, 2_147_483_647))
        timer.unref()
      }
      const stop = () => {
        clearTimeout(timer)
        disconnect()
      }
      entries.add(stop)
      expire()
      return () => {
        clearTimeout(timer)
        entries.delete(stop)
        if (!entries.size) connections.delete(digest)
      }
    },
  }
}
export type BrowserDevices = ReturnType<typeof browserDevices>
