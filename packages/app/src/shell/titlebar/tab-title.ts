import { isFallbackTitle } from "@opencode/util/session-title-fallback"

// Draft, preparing, and untitled session tabs share one localized label.
export function sessionTabTitle(title: string | undefined, fallback: string) {
  return !title || isFallbackTitle(title) ? fallback : title
}

// Both recent and older sessions use the UI language even when the OS uses different casing.
export function tabTitleMatcher(query: string, locale: string) {
  const value = query.trim().toLocaleLowerCase(locale)

  return (title: string) => title.toLocaleLowerCase(locale).includes(value)
}
