import { Tooltip } from "@opencode/ui/tooltip"
import { createEffect, createSignal, onCleanup, Show } from "solid-js"
import { linkLabelMatchesDestination } from "./link-segments"

type Tip = { anchor: HTMLElement; value: string }
type Hover = { status: "waiting"; tip: Tip; timer: number } | { status: "open"; tip: Tip }
const linkTitles = new WeakMap<HTMLAnchorElement, string>()

/** Markdown and session references generate their own DOM. Delegate so streaming can replace it without wrapping links. */
export function MessageLinkTooltip(props: { root: HTMLElement | undefined }) {
  const [hover, setHover] = createSignal<Hover>()

  createEffect(() => {
    const root = props.root
    if (!root) return

    let observer: MutationObserver | undefined
    const close = () => {
      const current = hover()
      if (!current) return
      if (current.status === "waiting") window.clearTimeout(current.timer)
      observer?.disconnect()
      window.removeEventListener("keydown", escape)
      setHover(undefined)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") close()
    }
    const enter = (event: Event, immediate: boolean) => {
      const anchor = event.target
      if (!(anchor instanceof HTMLAnchorElement || anchor instanceof HTMLButtonElement)) return
      if (hover()?.tip.anchor === anchor) return
      const value = tooltipValue(anchor)
      if (!value) return

      close()
      const tip = { anchor, value }
      const open = () => setHover({ status: "open", tip })
      if (immediate) open()
      else setHover({ status: "waiting", tip, timer: window.setTimeout(open, 600) })

      // Only watch while a tip is pending or visible. A streamed update can replace the active link in place.
      observer ??= new MutationObserver(() => {
        const current = hover()?.tip
        if (current && (!root.contains(current.anchor) || tooltipValue(current.anchor) !== current.value)) close()
      })
      observer.observe(root, {
        subtree: true,
        childList: true,
        characterData: true,
        attributeFilter: ["href", "title", "data-local-link", "data-session-id"],
      })
      window.addEventListener("keydown", escape)
    }
    const leave = (event: Event) => {
      if (event.target === hover()?.tip.anchor) close()
    }
    const pointerEnter = (event: PointerEvent) => {
      if (event.pointerType !== "touch") enter(event, false)
    }
    const focusIn = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement && event.target.matches(":focus-visible")) enter(event, true)
    }

    root.addEventListener("pointerenter", pointerEnter, true)
    root.addEventListener("pointerleave", leave, true)
    root.addEventListener("focusin", focusIn)
    root.addEventListener("focusout", leave)
    root.addEventListener("pointerdown", close, true)
    onCleanup(() => {
      close()
      root.removeEventListener("pointerenter", pointerEnter, true)
      root.removeEventListener("pointerleave", leave, true)
      root.removeEventListener("focusin", focusIn)
      root.removeEventListener("focusout", leave)
      root.removeEventListener("pointerdown", close, true)
    })
  })

  const openTip = () => {
    const current = hover()
    return current?.status === "open" ? current.tip : undefined
  }

  return (
    <Show when={openTip()} keyed>
      {(tip) => (
        <Tooltip
          anchor={tip.anchor}
          placement="top"
          value={tip.value}
          contentStyle={{ "max-width": "min(32rem, calc(100vw - 24px))", "overflow-wrap": "anywhere" }}
          forceOpen
        />
      )}
    </Show>
  )
}

function tooltipValue(anchor: HTMLElement) {
  if (!(anchor instanceof HTMLAnchorElement)) {
    return anchor.hasAttribute("data-session-reference") ? anchor.dataset.sessionId : undefined
  }

  // Migrate authored titles on interaction so streaming never has to scan or rewrite them.
  const title = anchor.getAttribute("title")
  if (title !== null) {
    linkTitles.set(anchor, title)
    anchor.removeAttribute("title")
  }

  const href = anchor.getAttribute("href")
  const address = href ?? anchor.dataset.localLink
  const label = anchor.textContent?.trim() ?? ""
  if (address && !linkLabelMatchesDestination(label, address, href === null ? undefined : anchor.href)) return address

  return linkTitles.get(anchor)
}
