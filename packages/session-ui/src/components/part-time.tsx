import { createMemo, Show } from "solid-js"
import { Tooltip } from "@opencode/ui/tooltip"
import { useI18n } from "@opencode/ui/context/i18n"
import { partTimeDetail, type TimelineTimeLabel } from "../timeline/time-label"

/**
 * A segment's start time, printed before its first line. Hover opens the same tooltip the turn footer uses; touch has
 * none, exactly as the footer behaves. Unlike the footer it is never focusable and stays out of the accessible name,
 * so a row that is a button keeps its name and gains no tab stop.
 *
 * The tooltip trigger is the box the row lays out, so a layout class such as `part-time-float` reaches that box.
 */
export function PartTime(props: { time?: TimelineTimeLabel; class?: string }) {
  const i18n = useI18n()
  const detail = createMemo(() => (props.time ? partTimeDetail(props.time.at, i18n.locale()) : ""))

  return (
    <Show when={props.time}>
      {(time) => (
        <Tooltip
          value={detail()}
          placement="top"
          openDelay={600}
          class={props.class ? `part-time-box ${props.class}` : "part-time-box"}
        >
          <time data-slot="part-time" dir="auto" dateTime={new Date(time().at).toISOString()} aria-hidden="true">
            {time().label}
          </time>
        </Tooltip>
      )}
    </Show>
  )
}
