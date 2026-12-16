import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import {
  DESKTOP_NATIVE_ENGLISH,
  DESKTOP_NATIVE_LOCALES,
  DESKTOP_NATIVE_LOCALE_TAGS,
  loadDesktopNativeBundle,
  type DesktopNativeKey,
  type DesktopNativeLocale,
  type DesktopNativeMessages,
} from "@opencode/app/i18n/desktop-native"

const plistKeys = {
  NSMicrophoneUsageDescription: "desktop.microphoneUsage",
  NSDocumentsFolderUsageDescription: "desktop.documentsFolderUsage",
  NSDesktopFolderUsageDescription: "desktop.desktopFolderUsage",
  NSDownloadsFolderUsageDescription: "desktop.downloadsFolderUsage",
  NSNetworkVolumesUsageDescription: "desktop.networkVolumesUsage",
  NSRemovableVolumesUsageDescription: "desktop.removableVolumesUsage",
} satisfies Record<string, DesktopNativeKey>

function usageDescriptions(messages: DesktopNativeMessages) {
  return Object.entries(plistKeys).map(([property, key]) => [property, messages[key]] as const)
}

export const macUsageDescriptions = Object.fromEntries(usageDescriptions(DESKTOP_NATIVE_ENGLISH))

function localizationTag(locale: DesktopNativeLocale) {
  const tag = new Intl.Locale(DESKTOP_NATIVE_LOCALE_TAGS[locale])

  // Keep script distinctions and the Brazilian Portuguese variant. Region-neutral resources cover
  // the other languages even if the system is set to a different region.
  if (locale === "br") return tag.baseName

  return tag.script ? `${tag.language}-${tag.script}` : tag.language
}

export async function writeMacUsageLocalizations(resources: string) {
  for (const locale of DESKTOP_NATIVE_LOCALES) {
    // The Info.plist itself supplies English and fallback strings.
    if (locale === "en") continue

    const bundle = await loadDesktopNativeBundle(locale)
    const directory = path.join(resources, `${localizationTag(locale)}.lproj`)

    const strings = usageDescriptions(bundle.messages)
      .map(([key, value]) => `${JSON.stringify(key)} = ${JSON.stringify(value)};`)
      .join("\n")

    await mkdir(directory, { recursive: true })
    await writeFile(path.join(directory, "InfoPlist.strings"), strings + "\n", "utf8")
  }
}
