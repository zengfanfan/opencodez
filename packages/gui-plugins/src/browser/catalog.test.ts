import { expect, test } from "bun:test"
import type { BuiltinCatalog } from "@opencode/plugin/gui/builtin"
import browser from "./index"

test("the browser's registered locales ship the automatic preview scale label", async () => {
  // SAFETY: the browser declares this catalog with builtinCatalog, which the host reads as BuiltinCatalog.
  const catalog = browser.i18n as BuiltinCatalog

  const labels = await Promise.all(
    Object.entries(catalog)
      .filter(([locale]) => locale !== "en")
      .map(async ([locale, entry]) => {
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- built-in catalog entries can be loaders or inline messages.
        const messages = typeof entry === "function" ? (await entry()).default : entry

        return { locale, fit: messages["viewport.fitPercent"] }
      }),
  )

  expect(labels.length).toBeGreaterThan(0)
  expect(labels.filter(({ fit }) => !fit?.includes("{{percent}}") || fit === catalog.en["viewport.fitPercent"])).toEqual(
    [],
  )
})
