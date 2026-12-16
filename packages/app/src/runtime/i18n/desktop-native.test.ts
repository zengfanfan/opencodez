import { describe, expect, test } from "bun:test"
import {
  createDesktopNativeBundle,
  DESKTOP_NATIVE_ENGLISH,
  DESKTOP_NATIVE_KEYS,
  DESKTOP_NATIVE_LOCALES,
  DESKTOP_NATIVE_LOCALE_TAGS,
  detectDesktopNativeLocale,
  DESKTOP_NATIVE_MAX_PAYLOAD_BYTES,
  formatDesktopCloseClients,
  formatDesktopNativeMessage,
  loadDesktopNativeBundle,
  parseDesktopNativeBundle,
} from "./desktop-native"
import { dict as zh } from "./zh"

describe("desktop native translations", () => {
  test("uses short tray actions and keeps the explicit quit confirmation label", () => {
    expect(zh["desktop.tray.open"]).toBe("打开")
    expect(zh["desktop.tray.quit"]).toBe("退出")
    expect(zh["desktop.close.quit"]).toBe("完全退出")
  })

  test("accepts the exact typed bundle", () => {
    const bundle = createDesktopNativeBundle("en", (key) => DESKTOP_NATIVE_ENGLISH[key])
    expect(parseDesktopNativeBundle(bundle)).toEqual(bundle)
  })

  test("rejects unsupported locales and mismatched key sets", () => {
    const bundle = createDesktopNativeBundle("en", (key) => DESKTOP_NATIVE_ENGLISH[key])
    expect(parseDesktopNativeBundle({ ...bundle, locale: "en-US" })).toBeUndefined()
    expect(
      parseDesktopNativeBundle({
        ...bundle,
        messages: Object.fromEntries(DESKTOP_NATIVE_KEYS.slice(1).map((key) => [key, bundle.messages[key]])),
      }),
    ).toBeUndefined()
    expect(parseDesktopNativeBundle({ ...bundle, messages: { ...bundle.messages, extra: "no" } })).toBeUndefined()
    expect(
      parseDesktopNativeBundle({
        ...bundle,
        messages: { ...bundle.messages, [DESKTOP_NATIVE_KEYS[0]]: "x".repeat(DESKTOP_NATIVE_MAX_PAYLOAD_BYTES) },
      }),
    ).toBeUndefined()
    expect(
      parseDesktopNativeBundle({ ...bundle, messages: { ...bundle.messages, [DESKTOP_NATIVE_KEYS[0]]: 1 } }),
    ).toBeUndefined()
  })

  test("interpolates native templates without changing unknown placeholders", () => {
    expect(formatDesktopNativeMessage("{{known}} {{unknown}}", { known: "yes" })).toBe("yes {{unknown}}")
  })

  test.each([
    ["en", "1", "2"],
    ["fa", "۱", "۲"],
  ] as const)("numbers clients of the same kind using the %s locale", (locale, first, second) => {
    const label = formatDesktopCloseClients(
      [{ kind: "tui" }, { kind: "web" }, { kind: "tui" }, { kind: "unknown" }],
      locale,
      (key, params) => formatDesktopNativeMessage(DESKTOP_NATIVE_ENGLISH[key], params),
    )

    expect(label.split("\n")).toEqual([
      "These clients are still connected",
      `Terminal interface ${first}`,
      `Browser ${first}`,
      `Terminal interface ${second}`,
      `Unknown client ${first}`,
    ])
  })

  test("the installer instructions name the installed command in every language", async () => {
    const bundles = await Promise.all(DESKTOP_NATIVE_LOCALES.map(loadDesktopNativeBundle))

    const wrongCommand = bundles
      .filter((bundle) => !/\bopencode\b/.test(bundle.messages["desktop.cli.installed.message"]))
      .map((bundle) => bundle.locale)

    expect(wrongCommand).toEqual([])
  })
})

describe("desktop native locale detection", () => {
  test("follows preference order and skips invalid or unsupported tags", () => {
    expect(detectDesktopNativeLocale(["not_a_locale", "fr-FR"])).toBe("fr")
    expect(detectDesktopNativeLocale(["eo", "de-DE"])).toBe("de")
  })

  test.each([
    [["zh-TW"], "zht"],
    [["zh-SG"], "zh"],
    [["pa-PK"], "pa"],
    [["pa-IN", "fr"], "fr"],
    [["az-Cyrl", "de"], "de"],
    [["sr-Cyrl"], "sr"],
    [["sr-Latn", "en"], "en"],
    [["uz-Latn"], "uz"],
    [["no"], "no"],
    [["nb-NO"], "no"],
    [["nn-NO"], "no"],
    [["he"], "he"],
    [["he-IL"], "he"],
  ])("uses Unicode likely subtags to map %p to %p", (tags, locale) => {
    expect<string | undefined>(detectDesktopNativeLocale([...tags])).toBe(locale)
  })
})

describe("desktop native ICU data", () => {
  test("accepts every locale in standard Intl formatters", () => {
    for (const locale of DESKTOP_NATIVE_LOCALES) {
      const tag = DESKTOP_NATIVE_LOCALE_TAGS[locale]
      expect(() => new Intl.Locale(tag), `${locale} locale`).not.toThrow()
      expect(() => new Intl.NumberFormat(tag), `${locale} number`).not.toThrow()
      expect(() => new Intl.DateTimeFormat(tag), `${locale} date`).not.toThrow()
      expect(() => new Intl.PluralRules(tag), `${locale} plural`).not.toThrow()
      expect(() => new Intl.ListFormat(tag), `${locale} list`).not.toThrow()
      expect(() => new Intl.DisplayNames(tag, { type: "language" }), `${locale} names`).not.toThrow()
      expect(() => new Intl.Segmenter(tag), `${locale} segmenter`).not.toThrow()
    }
  })
})
