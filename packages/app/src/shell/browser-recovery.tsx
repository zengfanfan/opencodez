import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { createMemo, createSignal, onCleanup, Show } from "solid-js"
// Keep the alternate connection dialog available when the original host cannot serve lazy chunks.
import { DialogServer } from "@/servers/connect/dialog"
import { useLanguage } from "@/runtime/i18n/language"
import { recoveryTiming } from "@/runtime/server/health-machine"
import { ServerConnection, useServers } from "@/runtime/server/registry"
import { useGlobal } from "@/runtime/server/runtime"

// Keep the shell mounted so a brief outage never discards the open route or its draft.
export function BrowserRecovery() {
  const global = useGlobal()
  const servers = useServers()
  const offline = () => {
    const conn = servers.list.length === 1 ? servers.list[0] : servers.list.find(servers.current)
    if (conn?.type !== "http") return
    if (global.servers.health[ServerConnection.key(conn)]?.type === "unreachable") return conn
  }

  return (
    <Show when={offline()} keyed>
      {(conn) => <RecoveryNotice conn={conn} />}
    </Show>
  )
}

function RecoveryNotice(props: { conn: ServerConnection.Http }) {
  const global = useGlobal()
  const language = useLanguage()
  const dialog = useDialog()
  const start = Date.now()
  const [now, setNow] = createSignal(start)
  const [busy, setBusy] = createSignal(false)
  const timer = setInterval(() => setNow(Date.now()), 1000)
  onCleanup(() => clearInterval(timer))

  const forbidden = () => {
    const health = global.servers.health[ServerConnection.key(props.conn)]
    return health?.type === "unreachable" && health.forbidden
  }
  const timing = createMemo(() => recoveryTiming(start, now(), global.servers.nextPoll()))
  const retry = () => {
    if (busy()) return
    setBusy(true)
    void global.servers.retry().finally(() => setBusy(false))
  }
  const another = () => dialog.show(() => <DialogServer mode="add" />)

  return (
    <div class="flex shrink-0 flex-wrap items-center justify-center gap-2 p-2 text-13-regular text-text bg-surface-raised-stronger-non-alpha">
      <span role="status">{language.t(forbidden() ? "server.offline.forbidden" : "server.offline.reconnecting")}</span>
      <Show when={forbidden() || timing().expanded}>
        <span class="break-all">{new URL(props.conn.http.url).origin}</span>
        <Show when={!forbidden()}>
          <span>{language.t("server.offline.details")}</span>
        </Show>
        <Show when={timing().seconds > 0 && !busy()} fallback={<span>{language.t("dialog.server.add.checking")}</span>}>
          <span>{language.t("server.offline.next", { time: "0:" + String(timing().seconds).padStart(2, "0") })}</span>
        </Show>
        <Button variant="neutral" onClick={another}>
          {language.t("server.offline.other")}
        </Button>
      </Show>
      <Button variant="neutral" disabled={busy()} onClick={retry}>
        {language.t("common.retry")}
      </Button>
    </div>
  )
}
