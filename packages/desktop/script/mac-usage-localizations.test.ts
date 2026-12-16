import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { DESKTOP_NATIVE_LOCALES } from "@opencode/app/i18n/desktop-native"
import { getConfig } from "../electron-builder.config"
import { writeMacUsageLocalizations } from "./mac-usage-localizations"

const usageKeys = [
  "NSMicrophoneUsageDescription",
  "NSDocumentsFolderUsageDescription",
  "NSDesktopFolderUsageDescription",
  "NSDownloadsFolderUsageDescription",
  "NSNetworkVolumesUsageDescription",
  "NSRemovableVolumesUsageDescription",
]

describe("macOS bundle permission descriptions", () => {
  test("retains an English description for each permission in the base Info.plist", () => {
    const { mac } = getConfig()

    for (const key of usageKeys) expect(mac?.extendInfo?.[key]).toBeString()
    expect(mac?.extendInfo?.NSMicrophoneUsageDescription).toBe("OpenCode uses your microphone for voice calls.")
  })

  test("writes localized InfoPlist.strings alongside Electron resources under system locale names", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "opencode-mac-usage-localizations-"))
    const resources = path.join(dir, "OpenCode.app", "Contents", "Resources")
    const electronPak = path.join(resources, "zh-Hans.lproj", "locale.pak")

    try {
      await mkdir(path.dirname(electronPak), { recursive: true })
      await writeFile(electronPak, "Electron locale")
      await writeMacUsageLocalizations(resources)

      const directories = await readdir(resources)
      expect(directories).toHaveLength(DESKTOP_NATIVE_LOCALES.length - 1)
      expect(directories).not.toContain("zht.lproj")
      expect(directories).not.toContain("br.lproj")
      expect(directories).not.toContain("no.lproj")
      expect(await readFile(electronPak, "utf8")).toBe("Electron locale")

      const examples = new Map([
        ["zh-Hans.lproj", "OpenCode 使用你的麦克风进行语音通话。"],
        ["zh-Hant.lproj", "OpenCode 會在語音通話時使用你的麥克風。"],
        ["pt-BR.lproj", "O OpenCode usa seu microfone para chamadas de voz."],
        ["nb.lproj", "OpenCode bruker mikrofonen din til taleanrop."],
        ["pa-Arab.lproj", "OpenCode وائس کالاں لئی تہاڈا مائیکروفون ورتدا اے۔"],
      ])

      for (const directory of directories) {
        const contents = await readFile(path.join(resources, directory, "InfoPlist.strings"), "utf8")
        const rows = contents.trimEnd().split("\n")

        expect(rows).toHaveLength(usageKeys.length)

        for (const [index, key] of usageKeys.entries()) {
          const prefix = `"${key}" = `

          expect(rows[index]).toStartWith(prefix)
          expect(rows[index]).toEndWith(";")
          const value: string = JSON.parse(rows[index].slice(prefix.length, -1))

          expect(value.trim()).not.toBe("")

          if (key === "NSMicrophoneUsageDescription" && examples.has(directory)) {
            expect(value).toBe(examples.get(directory))
            examples.delete(directory)
          }
        }
      }

      expect(examples.size).toBe(0)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
