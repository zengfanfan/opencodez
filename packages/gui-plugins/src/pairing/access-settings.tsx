import { createLatest, usePlugin, type IpcClient } from "@opencode/plugin/gui"
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { createStore } from "solid-js/store"
import type { Pairing } from "./contract"
import type definition from "./index"

type Client = IpcClient<typeof Pairing.spec>

export function AccessSettings(props: { client: Client; local?: string; pair: (origin: string) => void }) {
  const ctx = usePlugin<typeof definition>()
  const ui = ctx.ui

  const lastUsed = createMemo(() =>
    new Intl.DateTimeFormat(ctx.locale.locale(), { dateStyle: "medium", timeStyle: "medium" }),
  )

  const [revision, refresh] = createSignal(0)
  const devices = createLatest(revision, (_, signal) => props.client.devices({ signal }))
  const lan = createLatest(revision, (_, signal) => props.client.lan({ signal }))
  const [form, update] = createStore({ hostname: "", port: "8443", cert: "", key: "" })
  const [editing, setEditing] = createSignal(false)
  const [confirm, setConfirm] = createSignal<string>()
  const [feedback, setFeedback] = createSignal<"local.copied" | "devices.error" | "lan.error">()
  const [busy, setBusy] = createSignal(false)
  const controller = new AbortController()
  const signal = controller.signal
  onCleanup(() => controller.abort())

  // Serialize changes and refresh from main only after the operation succeeded. A new provider remounts this component.
  async function run(action: "lan" | "devices" | "open" | "copy", work: () => Promise<void>) {
    if (busy()) return
    setBusy(true)
    setFeedback()

    try {
      await work()

      if (signal.aborted) return

      if (action === "lan") setEditing(false)

      if (action === "copy") setFeedback("local.copied")

      if (action === "devices" || action === "lan") {
        setConfirm()
        refresh((n) => n + 1)
      }
    } catch {
      if (!signal.aborted) setFeedback(action === "lan" ? "lan.error" : "devices.error")
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }

  const revoke = (id: string) => (
    <Show
      when={confirm() === id}
      fallback={
        <ui.Button disabled={busy()} onClick={() => setConfirm(id)}>
          {ctx.t(id === "all" ? "devices.all" : "devices.remove")}
        </ui.Button>
      }
    >
      <ui.Button disabled={busy()} onClick={() => setConfirm()}>
        {ctx.t("devices.cancel")}
      </ui.Button>
      <ui.Button disabled={busy()} onClick={() => void run("devices", () => props.client.revoke(id, { signal }))}>
        {ctx.t("devices.confirm")}
      </ui.Button>
    </Show>
  )

  const enable = () =>
    run("lan", async () => {
      await props.client.setLan(
        {
          hostname: form.hostname.trim(),
          port: Number(form.port),
          cert: form.cert.trim(),
          key: form.key.trim(),
        },
        { signal },
      )
    })

  const fields = ["hostname", "port", "cert", "key"] as const
  const error = () => feedback() ?? (devices.error || lan.error ? "devices.error" : undefined)

  return (
    <>
      <Show when={props.local}>
        {(url) => (
          <ui.SettingsSection>
            <ui.SettingsRow title={ctx.t("local.title")} description={url()}>
              <ui.Button disabled={busy()} onClick={() => void run("copy", () => ctx.system.copy(url()))}>
                {ctx.t(feedback() === "local.copied" ? "local.copied" : "local.copy")}
              </ui.Button>
              <ui.Button disabled={busy()} onClick={() => void run("open", () => props.client.open({ signal }))}>
                {ctx.t("local.open")}
              </ui.Button>
            </ui.SettingsRow>
          </ui.SettingsSection>
        )}
      </Show>
      <ui.SettingsSection
        footer={
          <Show when={error()}>
            {(key) => (
              <Show when={key() !== "local.copied"}>
                <p role="alert" class="text-text-danger-base">
                  {ctx.t(key())}
                </p>
              </Show>
            )}
          </Show>
        }
      >
        <ui.SettingsRow title={ctx.t("lan.title")} description={lan.latest?.origin ?? ctx.t("lan.description")}>
          <Show
            when={lan.latest?.origin}
            fallback={
              <ui.Button disabled={busy() || !lan.latest || lan.loading} onClick={() => setEditing(!editing())}>
                {ctx.t(editing() ? "devices.cancel" : "lan.configure")}
              </ui.Button>
            }
          >
            {(origin) => (
              <>
                <ui.Button disabled={busy() || lan.loading} onClick={() => props.pair(origin())}>
                  {ctx.t("lan.pair")}
                </ui.Button>
                <ui.Button
                  disabled={busy() || lan.loading}
                  onClick={() => void run("lan", async () => {
                    await props.client.setLan({ enabled: false }, { signal })
                  })}
                >
                  {ctx.t("lan.disable")}
                </ui.Button>
              </>
            )}
          </Show>
        </ui.SettingsRow>
        <Show when={editing() && !lan.latest?.origin}>
          <For each={fields}>
            {(field) => {
              const label = ctx.t(field === "hostname" ? "lan.host" : `lan.${field}`)

              return (
                <ui.SettingsRow title={label}>
                  <ui.TextInput label={label} value={form[field]} onInput={(value) => update(field, value)} />
                </ui.SettingsRow>
              )
            }}
          </For>
          <ui.SettingsRow title={ctx.t("lan.warning")}>
            <ui.Button disabled={busy() || !fields.every((key) => form[key].trim())} onClick={() => void enable()}>
              {ctx.t("lan.enable")}
            </ui.Button>
          </ui.SettingsRow>
        </Show>
      </ui.SettingsSection>
      <ui.SettingsSection>
        <ui.SettingsRow title={ctx.t("devices.title")} description={ctx.t("devices.description")}>
          <ui.Button
            disabled={busy() || devices.loading || lan.loading}
            onClick={() => {
              setFeedback()
              refresh((n) => n + 1)
            }}
          >
            {ctx.t("devices.refresh")}
          </ui.Button>
          <Show when={devices.latest?.devices.length}>{revoke("all")}</Show>
        </ui.SettingsRow>
        <For each={devices.latest?.devices}>
          {(device) => (
            <ui.SettingsRow
              title={device.browser}
              description={ctx.t("devices.used", { time: lastUsed().format(device.lastUsed) })}
            >
              {revoke(device.id)}
            </ui.SettingsRow>
          )}
        </For>
        <Show when={devices.latest && !devices.latest.devices.length}>
          <ui.SettingsRow title={ctx.t("devices.empty")} />
        </Show>
      </ui.SettingsSection>
    </>
  )
}
