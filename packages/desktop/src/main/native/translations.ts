import {
  DESKTOP_NATIVE_ENGLISH,
  DESKTOP_NATIVE_KEYS,
  DESKTOP_NATIVE_LOCALES,
  DESKTOP_NATIVE_LOCALE_TAGS,
  detectDesktopNativeLocale,
  formatDesktopNativeMessage,
  loadDesktopNativeBundle,
  type DesktopNativeBundle,
  type DesktopNativeKey,
} from "@opencode/app/i18n/desktop-native"
import { Effect, Option, Schema } from "effect"
import type { StateStore } from "../storage/state"

let bundle: DesktopNativeBundle = { locale: "en", messages: { ...DESKTOP_NATIVE_ENGLISH } }

const listeners = new Set<() => void>()

const storedNativeLocale = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ locale: Schema.Literals(DESKTOP_NATIVE_LOCALES) })),
)

export function initializeNativeTranslations(storage: Pick<StateStore, "get">, systemLanguages: readonly string[]) {
  return Effect.gen(function* () {
    const current = bundle

    const raw = yield* Effect.try(() => storage.get("opencode.global.dat", "language")).pipe(
      Effect.catch((error) => Effect.logWarning("failed to read the desktop language", { error }).pipe(Effect.as(null))),
    )

    const saved = Option.getOrUndefined(storedNativeLocale(raw))

    const startup = yield* Effect.tryPromise(() =>
      loadDesktopNativeBundle(saved?.locale ?? detectDesktopNativeLocale(systemLanguages)),
    ).pipe(
      Effect.tapError((error) => Effect.logWarning("failed to load native translations", { error })),
      Effect.option,
    )

    // A language selected while the startup dictionary was loading takes precedence.
    if (bundle === current && Option.isSome(startup)) setNativeTranslations(startup.value)
  })
}

export function setNativeTranslations(next: DesktopNativeBundle) {
  const previous = bundle
  bundle = next

  if (
    next.locale === previous.locale &&
    DESKTOP_NATIVE_KEYS.every((key) => next.messages[key] === previous.messages[key])
  ) {
    return false
  }

  listeners.forEach((listener) => listener())

  return true
}

export function nativeT(key: DesktopNativeKey, params?: Record<string, string | number>) {
  const message = bundle.messages[key]
  return formatDesktopNativeMessage(
    import.meta.env.OPENCODE_CHANNEL === "prod" ? message.replace(/OpenCode(?!Z)/g, "OpenCodeZ") : message,
    params,
  )
}

/** Language tags with their names in the app locale, sorted for a menu. */
export function nativeLanguageOptions(tags: readonly string[]) {
  const locale = DESKTOP_NATIVE_LOCALE_TAGS[bundle.locale]
  const names = new Intl.DisplayNames([locale], { type: "language" })

  return tags
    .map((tag) => ({ tag, label: names.of(tag) ?? tag }))
    .toSorted((a, b) => a.label.localeCompare(b.label, locale))
}

/** The current app locale. GUI plugin catalogs resolve against it. */
export function nativeLocale() {
  return bundle.locale
}

/** Runs after the renderer pushes a different bundle, such as when the user switches language. */
export function onNativeTranslations(listener: () => void) {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

/** A shared app message for a key that is only known at runtime, such as one a plugin asks for. */
export function nativeMessage(key: string) {
  const messages: Readonly<Record<string, string>> = bundle.messages

  return Object.hasOwn(messages, key) ? messages[key] : undefined
}

export function nativePluralCategory(count: number) {
  return new Intl.PluralRules(DESKTOP_NATIVE_LOCALE_TAGS[bundle.locale]).select(count)
}

// Same placeholder syntax the renderer's language API resolves, so one catalog serves both hosts.
export function formatNativeTemplate(template: string, params?: Readonly<Record<string, string | number | boolean>>) {
  if (!params) return template

  return template.replace(/\{\{\s*([^{}\s]+)\s*\}\}/g, (match, key: string) =>
    Object.hasOwn(params, key) ? String(params[key]) : match,
  )
}
