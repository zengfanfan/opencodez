import { displayVersion } from "@opencode/util/opencodez"
import type { AppUpdater } from "electron-updater"
import { GitHubProvider } from "electron-updater/out/providers/GitHubProvider.js"
import { installer } from "./release"

type Args = ConstructorParameters<typeof GitHubProvider>
const source = { provider: "github", owner: "zengfanfan", repo: "opencodez", channel: "latest" } as const

// Keep electron-updater out of release.ts, which the renderer also imports.
export class ReleaseProvider extends GitHubProvider {
  constructor(_options: unknown, updater: Args[1], runtime: Args[2]) {
    super(source, updater, runtime)
  }

  override getBlockMapFiles(url: URL, oldVersion: string, newVersion: string) {
    // The upstream substitution expects numeric versions in the URL. Our GitHub
    // release paths use tags instead, including when skipping several releases.
    const old = displayVersion(oldVersion)
    const next = displayVersion(newVersion)
    const base = `https://github.com/${source.owner}/${source.repo}/releases/download`
    if (old === oldVersion || next === newVersion || old === next || url.href !== `${base}/${next}/${installer}`)
      throw new Error("Invalid OpenCodeZ block map source")
    return super.getBlockMapFiles(url, old, next)
  }
}

export function configureFeed(client: AppUpdater, channel: string, platform: NodeJS.Platform) {
  if (channel === "prod" && platform === "win32")
    client.setFeedURL({ provider: "custom", updateProvider: ReleaseProvider })
}
