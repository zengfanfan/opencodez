import { createBrowserDraftStore } from "@/runtime/persistence/drafts"
import type { Platform } from "./platform"

export function createWebPlatform(version: string, browserAccess?: Platform["browserAccess"]) {
  const platform: Platform = {
    platform: "web",
    browserAccess,
    draftStore: createBrowserDraftStore(
      browserDraftNamespace(browserAccess, () => window.localStorage),
    ),
    version,
    openExternal(value) {
      if (!URL.canParse(value)) return
      const url = new URL(value)

      if (url.protocol !== "http:" && url.protocol !== "https:" && url.protocol !== "mailto:") return
      window.open(url.href, "_blank", "noopener,noreferrer")
    },
    restart: async () => window.location.reload(),
    async notify(title, description, onClick) {
      if (!("Notification" in window)) return

      const permission =
        Notification.permission === "default"
          ? await Notification.requestPermission().catch(() => "denied")
          : Notification.permission

      if (permission !== "granted") return

      if (document.visibilityState === "visible" && document.hasFocus()) return

      const notification = new Notification(title, {
        body: description ?? "",
        icon: "https://opencode.ai/favicon-96x96-v3.png",
      })

      notification.onclick = () => {
        window.focus()
        onClick?.()
        notification.close()
      }
    },
  }

  return {
    platform,
    currentServerUrl: getCurrentServerUrl(),
  }
}

// Bind existing browser drafts to the first authenticated instance. A different server
// reusing this origin must never inherit those drafts, including after password rotation.
export function browserDraftNamespace(
  access: Platform["browserAccess"],
  open: () => Pick<Storage, "getItem" | "setItem">,
) {
  const key = "opencode.browser.draft-owner"
  try {
    const storage = open()
    const owner = storage.getItem(key)
    if (!access) return owner ? "unverified" : undefined
    if (!access.authenticated) return "signed-out-" + access.instance
    if (!owner) storage.setItem(key, access.instance)
    if (storage.getItem(key) === access.instance) return
  } catch {
    // Restricted storage cannot safely claim unbound legacy drafts.
  }
  return access?.authenticated ? access.instance : "unverified"
}

export function getCurrentServerUrl() {
  if (import.meta.env.VITE_OPENCODE_SERVER_MODE === "none") return undefined

  if (import.meta.env.DEV) {
    const loopback =
      location.hostname === "localhost" || location.hostname === "[::1]" || location.hostname.startsWith("127.")

    const host = import.meta.env.VITE_OPENCODE_SERVER_HOST ?? (loopback ? location.hostname : "localhost")

    return `http://${host}:${import.meta.env.VITE_OPENCODE_SERVER_PORT ?? "4096"}`
  }

  return location.origin
}
