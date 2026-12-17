import type { getConfig } from "../electron-builder.config"

// --dir skips electron-builder's updater config. Serialize only the public feed fields.
export function updateConfig(publish: ReturnType<typeof getConfig>["publish"], name: string) {
  const cache = name.replace(/[/\\:*?"<>|]/g, "").toLowerCase()
  if ("owner" in publish) {
    return [
      "provider: github",
      `owner: ${publish.owner}`,
      `repo: ${publish.repo}`,
      `channel: ${publish.channel}`,
      "updaterCacheDirName: opencodez-updater",
      "",
    ].join("\n")
  }
  return [
    "provider: generic",
    `url: ${publish.url}`,
    `channel: ${publish.channel}`,
    `updaterCacheDirName: '${cache}-updater'`,
    "",
  ].join("\n")
}
