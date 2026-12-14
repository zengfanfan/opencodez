import { tokensPerSecondDecimals } from "@opencode/util/session-turn"

export type MetaItem = { label: string; model?: true; provider?: string; variant?: string }

// Only values below 10 whose first decimal survives rounding get a decimal; everything else reads as a whole number.
export function formatTokensPerSecond(value: number, locale: string) {
  const fractionDigits = tokensPerSecondDecimals(value)

  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(value)
}

// Only replies use a second line. Effort stays with the model on both footers.
export function formatMetaText(items: readonly MetaItem[], footer: "user" | "reply", speed?: string) {
  if (items.length === 0) return ""

  const model = items.find((item) => item.model)
  const summary = items.filter((item) => !item.model).map((item) => item.label)
  if (speed) summary.push(speed)

  const source = model && [model.provider, model.label].filter(Boolean).join(" / ")
  const detail = [source, model?.variant].filter(Boolean).join(" ")

  return [summary.join(" · "), detail].filter(Boolean).join(footer === "user" ? " · " : "\n")
}
