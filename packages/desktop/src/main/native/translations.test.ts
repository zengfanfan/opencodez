import { afterEach, describe, expect, test } from "bun:test"
import { DESKTOP_NATIVE_ENGLISH } from "@opencode/app/i18n/desktop-native"
import { Effect } from "effect"
import { openDatabase } from "../storage/database"
import { createStateStore } from "../storage/state"
import {
  initializeNativeTranslations,
  nativeLocale,
  nativeT,
  onNativeTranslations,
  setNativeTranslations,
} from "./translations"

const english = () => ({ locale: "en" as const, messages: { ...DESKTOP_NATIVE_ENGLISH } })

afterEach(() => {
  setNativeTranslations(english())
})

describe("native language before the renderer starts", () => {
  test.each([
    {
      raw: '{"locale":"fr"}',
      system: ["zh-TW"],
      locale: "fr",
      menu: "Fichier",
      recovery: "Échec du chargement d'OpenCode",
    },
    { raw: null, system: ["zh-Hant-HK"], locale: "zht", menu: "檔案", recovery: "OpenCode 載入失敗" },
    { raw: '{"locale":"fr"', system: ["zh-CN"], locale: "zh", menu: "文件", recovery: "OpenCode 加载失败" },
    {
      raw: '{"locale":"xx"}',
      system: ["xx", "ja-JP"],
      locale: "ja",
      menu: "ファイル",
      recovery: "OpenCodeを読み込めませんでした",
    },
    { raw: '{"x":{"locale":"fr"}}', system: ["xx"], locale: "en", menu: "File", recovery: "OpenCode failed to load" },
  ])("loads $locale before the renderer from stored preference or preferred OS languages", async (entry) => {
    const database = openDatabase(":memory:")
    const storage = createStateStore(database.db)

    try {
      if (entry.raw !== null) {
        storage.set("opencode.global.dat", "language", entry.raw)
        storage.flush()
      }

      await Effect.runPromise(initializeNativeTranslations(storage, entry.system))

      expect(nativeLocale()).toBe(entry.locale)
      expect(nativeT("desktop.menu.file")).toBe(entry.menu)
      expect(nativeT("desktop.recovery.loadFailed")).toBe(entry.recovery)
      expect(
        nativeT("desktop.recovery.loadFailed.detail", {
          window: "window-1",
          url: "oc://renderer/index.html",
          code: -105,
          description: "ERR_NAME_NOT_RESOLVED",
        }),
      ).toContain("-105 ERR_NAME_NOT_RESOLVED")
    } finally {
      storage.close()
      database.close()
    }
  })

  test.each([
    ["hr", "Datoteka", "OpenCode se nije uspio učitati", "mikrofon"],
    ["hu", "Fájl", "Az OpenCode betöltése sikertelen", "mikrofont"],
    ["is", "Skrá", "Ekki tókst að hlaða OpenCode", "hljóðnemann"],
    ["lt", "Failas", "OpenCode įkelti nepavyko", "mikrofoną"],
  ] as const)("uses the correct native menu, recovery and permission messages for %s", async (locale, menu, recovery, microphone) => {
    await Effect.runPromise(initializeNativeTranslations({ get: () => JSON.stringify({ locale }) }, []))

    expect(nativeT("desktop.menu.file")).toBe(menu)
    expect(nativeT("desktop.recovery.loadFailed")).toBe(recovery)
    expect(nativeT("desktop.microphoneUsage")).toContain(microphone)
    expect(nativeT("desktop.cli.installed.message", { path: "/bin/opencode" })).toContain("'opencode'")
  })

  test("an English renderer update wins over an in-flight non-English startup dictionary", async () => {
    const observed: string[] = []
    const stop = onNativeTranslations(() => observed.push(nativeLocale()))

    try {
      const startup = Effect.runPromise(initializeNativeTranslations({ get: () => '{"locale":"fr"}' }, ["en-US"]))
      expect(setNativeTranslations(english())).toBe(false)
      await startup

      expect(nativeLocale()).toBe("en")
      expect(observed).toEqual([])
    } finally {
      stop()
    }
  })
})
