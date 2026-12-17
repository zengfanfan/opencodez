import { Button } from "@opencode/ui/button"
import { createEffect, createMemo, createSignal, onCleanup, Show, untrack } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { useServerSDK } from "@/runtime/server/client"
import { useData } from "@/runtime/server/current"
import { transition, view, type Event, type State } from "./go-status-machine"

// A model list may be empty precisely when the user needs to see the reason and retry.
export function GoModelStatus(props: { directory?: string; hasModels: boolean; active?: boolean; provider?: string }) {
  const sdk = useServerSDK()
  const data = useData()
  const directory = () => props.directory ?? data.location.default().directory
  const visible = () => props.active !== false && (!props.provider || props.provider === "opencode-go")
  return (
    <Show keyed when={visible() && sdk.connection.status() === "connected" && directory()}>
      {(path) => <GoNotice directory={path} hasModels={props.hasModels} />}
    </Show>
  )
}

function GoNotice(props: { directory: string; hasModels: boolean }) {
  const sdk = useServerSDK()
  const language = useLanguage()
  const [state, setState] = createSignal<State>({ type: "hidden" })
  const dispatch = (event: Event) => setState((current) => transition(current, event))
  const notice = createMemo(() => view(state()))

  createEffect(() => {
    const request = state()
    if (request.type !== "loading") return
    const { attempt, generation } = request
    const controller = new AbortController()
    const options = { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]) }
    const location = { directory: props.directory }
    onCleanup(() => controller.abort())
    const load = async () => {
      const api = sdk.api.experimental.model
      return generation === undefined
        ? api.goStatus({ location }, options)
        : api.retryGo({ location, generation }, options)
    }
    void load().then(
      (result) => {
        if (result?.data?.status) dispatch({ type: "loaded", attempt, value: result.data })
        else dispatch({ type: "failed", attempt, unsupported: true })
      },
      (error: unknown) => {
        const cause = error instanceof Error ? error.cause : undefined
        // Older servers may respond with an empty 404, JSON error or the web app's HTML fallback.
        const unsupported =
          (!!cause && typeof cause === "object" && "status" in cause && cause.status === 404) ||
          (error instanceof Error &&
            (error.name === "NotFound" ||
              (error.name === "Error" && !error.message) ||
              ("reason" in error &&
                (error.reason === "UnsupportedContentType" || error.reason === "MalformedResponse"))))
        dispatch({ type: "failed", attempt, unsupported })
      },
    )
  })

  const refresh = () => dispatch({ type: "refresh", attempt: Symbol() })
  onCleanup(
    sdk.event.on("credential.switched", (event) => {
      if (event.data.integrationID === "opencode-go") refresh()
    }),
  )
  onCleanup(
    sdk.event.on("model.updated", (event) => {
      if (!event.location || event.location.directory === props.directory) refresh()
    }),
  )
  onCleanup(() => dispatch({ type: "disposed" }))
  untrack(refresh)

  const message = createMemo(() => {
    const value = notice()
    if (!value) return
    switch (value.status) {
      case "checking":
        return language.t("model.go.checking")
      case "confirmed":
        return props.hasModels ? undefined : language.t("model.go.empty")
      case "stale":
        return value.confirmedAt === undefined
          ? language.t("model.go.unavailable")
          : language.t("model.go.stale", { time: new Date(value.confirmedAt).toLocaleString(language.intl()) })
      case "unauthorized":
        return language.t("model.go.unauthorized")
      case "unavailable":
        return language.t("model.go.unavailable")
    }
  })

  const warning = createMemo(() => {
    const value = notice()
    return value && "storageError" in value && value.storageError ? language.t("model.go.storageError") : undefined
  })

  return (
    <Show when={message() || warning()}>
      <div class="flex shrink-0 items-center gap-2 px-3 py-2 text-12-regular text-v2-text-text-muted">
        <span class="min-w-0 flex-1" role="status">
          {[message(), warning()].filter(Boolean).join(" ")}
        </span>
        <Show when={notice()?.retry}>
          <Button size="small" variant="neutral" onClick={() => dispatch({ type: "retry", attempt: Symbol() })}>
            {language.t("common.retry")}
          </Button>
        </Show>
      </div>
    </Show>
  )
}
