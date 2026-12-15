import { Button } from "@opencode/ui/button"
import { Wordmark } from "@opencode/ui/wordmark"
import { createSignal, onCleanup, Show } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { usePlatform } from "@/runtime/platform/platform"
import { useServers } from "@/runtime/server/registry"
import { browserStatus, requestApproval, signOut, type Approval } from "./browser-auth"

export function DesktopApproval(props: { onOther: () => void }) {
  const language = useLanguage()
  const access = usePlatform().browserAccess
  const [remember, setRemember] = createSignal(true)
  const [state, setState] = createSignal<Approval>({ type: access?.failedTicket ? "expired" : "idle" })
  let active: AbortController | undefined
  onCleanup(() => active?.abort())

  const waiting = () => ["requesting", "pending", "approved"].includes(state().type)

  const code = () => {
    const step = state()

    return step.type === "pending" ? step.code : undefined
  }

  const request = async () => {
    if (waiting()) return
    active = new AbortController()
    const signal = active.signal
    await requestApproval(remember(), signal, setState)

    if (signal.aborted || state().type !== "approved") return
    const status = await browserStatus()

    if (signal.aborted) return

    if (!status?.authenticated) return setState({ type: "failed" })
    // Recreate the browser platform with its authenticated draft store and fresh /api/info.
    const path = status.instance === access?.instance ? location.pathname + location.search : "/"
    history.replaceState(history.state, "", path + "#oc-paired")
    location.reload()
  }

  const cancel = () => {
    active?.abort()
    setState({ type: "idle" })
  }

  return (
    <main data-component="connect-server" aria-labelledby="desktop-approval-title">
      <div class="server-connect-content">
        <div class="server-connect-brand" role="img" aria-label="OpenCode">
          <Wordmark />
        </div>
        <header>
          <h1 id="desktop-approval-title">{language.t("server.browser.title")}</h1>
          <p>{location.origin}</p>
        </header>
        <Show when={state().type !== "idle"}>
          <p role="status" class="text-center">
            {language.t(`server.browser.${state().type}`)}
          </p>
        </Show>
        <Show when={code()}>
          {(value) => (
            <strong class="text-center text-3xl tracking-widest tabular-nums" dir="ltr">
              {value()}
            </strong>
          )}
        </Show>
        <Show
          when={!waiting()}
          fallback={
            <Button variant="neutral" onClick={cancel} disabled={state().type === "approved"}>
              {language.t("common.cancel")}
            </Button>
          }
        >
          <Button variant="contrast" size="large" onClick={() => void request()}>
            {language.t("server.browser.request")}
          </Button>
          <label class="flex items-center gap-2">
            <input
              type="checkbox"
              checked={remember()}
              onChange={(event) => setRemember(event.currentTarget.checked)}
            />
            {language.t("server.browser.remember")}
          </label>
          <Button variant="ghost-muted" onClick={props.onOther}>
            {language.t("server.browser.other")}
          </Button>
        </Show>
      </div>
    </main>
  )
}

export function BrowserLogout() {
  const language = useLanguage()
  const servers = useServers()
  const platform = usePlatform()
  const [busy, setBusy] = createSignal(false)
  const [failed, setFailed] = createSignal(false)

  const logout = async () => {
    if (busy()) return
    setBusy(true)

    if (await signOut()) {
      // A previously stored fallback password must not sign this origin back in.
      const current = servers.list.find((conn) => conn.type === "http" && conn.http.url === location.origin)

      if (current?.type === "http" && current.http.password) {
        servers.add({ ...current, http: { url: location.origin, password: undefined } })
      }

      location.replace("/")

      return
    }

    setBusy(false)
    setFailed(true)
  }

  return (
    <Show when={platform.browserAccess?.authenticated}>
      <Show when={failed()}>
        <span role="alert">{language.t("server.browser.logoutFailed")}</span>
      </Show>
      <Button variant="neutral" disabled={busy()} onClick={() => void logout()}>
        {language.t("server.browser.logout")}
      </Button>
    </Show>
  )
}
