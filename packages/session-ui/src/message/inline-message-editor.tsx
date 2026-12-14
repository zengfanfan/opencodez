import { createMediaQuery } from "@solid-primitives/media"
import { createMemo, createSignal, onMount, Show } from "solid-js"
import { Button } from "@opencode/ui/button"
import { useI18n } from "@opencode/ui/context/i18n"
import { Icon } from "@opencode/ui/icon"
import { IconButton } from "@opencode/ui/icon-button"
import { Loader } from "@opencode/ui/loader"
import { Tooltip } from "@opencode/ui/tooltip"
import type { SessionUserActions } from "../actions"

export function InlineMessageEditor(props: {
  initial: string
  selection?: SessionUserActions["editSelection"]
  sending: boolean
  onCancel: () => void
  onSend: (text: string) => void
}) {
  const i18n = useI18n()
  const touch = createMediaQuery("(hover: none) and (pointer: coarse)")
  const [text, setText] = createSignal(props.initial)
  const selection = createMemo(() => props.selection?.())
  const disabled = () => props.sending || !text().trim() || (!!props.selection && !selection())
  let editor!: HTMLTextAreaElement

  // Grow to the same limit as the chat composer, then scroll inside the editor.
  const resize = () => {
    editor.style.height = "auto"
    editor.style.height = editor.scrollHeight + "px"
  }

  onMount(() => {
    resize()
    editor.focus()
    editor.setSelectionRange(editor.value.length, editor.value.length)
  })

  const send = () => {
    if (!disabled()) props.onSend(text())
  }

  return (
    <div
      data-prevent-autofocus
      class="my-1 w-full rounded-xl border border-v2-border-border-base bg-v2-background-bg-base shadow-[var(--v2-elevation-raised)] focus-within:border-v2-border-border-strong"
    >
      <textarea
        ref={editor}
        aria-label={i18n.t("ui.messagePart.title.edit")}
        dir="auto"
        rows={1}
        spellcheck
        autocapitalize="sentences"
        autocorrect="on"
        enterkeyhint={touch() ? "enter" : undefined}
        class="block min-h-12 max-h-[180px] w-full resize-none bg-transparent px-4 pt-2 text-[13px] font-[440] leading-5 text-v2-text-text-base focus:outline-none"
        value={text()}
        readOnly={props.sending}
        onInput={(event) => {
          setText(event.currentTarget.value)
          resize()
        }}
        onKeyDown={(event) => {
          // IME confirmation can arrive after compositionend with only keyCode 229.
          if (event.isComposing || event.keyCode === 229) return
          if (event.key === "Escape") {
            event.preventDefault()
            event.stopPropagation()
            if (!props.sending) props.onCancel()
            return
          }
          if (event.key !== "Enter" || event.shiftKey || (touch() && !event.ctrlKey && !event.metaKey)) return
          event.preventDefault()
          event.stopPropagation()
          if (!event.repeat) send()
        }}
      />
      <div class="flex min-h-10 items-center justify-end gap-2 px-2">
        <Show when={selection()}>
          {(current) => (
            <div class="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 py-1 ps-2 text-[13px] leading-4 text-v2-text-text-muted [overflow-wrap:anywhere]">
              <span class="capitalize text-v2-text-text-base">{current().agent}</span>
              <span>{current().model}</span>
              <span class="capitalize">{current().variant}</span>
            </div>
          )}
        </Show>
        <Button variant="ghost" disabled={props.sending} onClick={props.onCancel}>
          {i18n.t("ui.common.cancel")}
        </Button>
        <Tooltip value={i18n.t("ui.promptInput.send")} placement="top">
          <IconButton
            variant="submit"
            class="size-7 rounded-md p-[6px]"
            icon={props.sending ? <Loader class="size-4" /> : <Icon name="arrow-up" />}
            aria-label={i18n.t("ui.promptInput.send")}
            aria-busy={props.sending}
            disabled={disabled()}
            onClick={send}
          />
        </Tooltip>
      </div>
    </div>
  )
}
