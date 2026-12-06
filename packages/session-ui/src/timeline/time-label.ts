/** A start time shown on a row's first line: the raw moment, and the short label to print. */
export type TimelineTimeLabel = { at: number; label: string }

const clockFormats = new Map<string, Intl.DateTimeFormat>()

const dateFormats = new Map<string, Intl.DateTimeFormat>()

export function clockFormat(locale: string) {
  const cached = clockFormats.get(locale)

  if (cached) return cached

  const format = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })

  clockFormats.set(locale, format)

  return format
}

export function dateFormat(locale: string) {
  const cached = dateFormats.get(locale)

  if (cached) return cached

  const format = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" })

  dateFormats.set(locale, format)

  return format
}

/** The full time a hover tooltip shows, formatted for the current locale. */
export function partTimeDetail(at: number, locale: string) {
  return new Intl.DateTimeFormat(locale, {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    timeZoneName: "short",
  }).format(at)
}

export function sameDay(a: number, b: number) {
  const left = new Date(a)
  const right = new Date(b)

  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  )
}
