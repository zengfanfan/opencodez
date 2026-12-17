import { displayVersion } from "@opencode/util/opencodez"

export const installer = "opencodez-desktop-win-x64.exe"

export function updateLabel(channel: string, version: string) {
  return channel === "prod" ? displayVersion(version) : version
}

// The GitHub provider resolves assets relative to the selected tag. Reject mismatched
// metadata before staging an installer whose version belongs to another release.
export function verifyRelease(info: { version: string; files?: readonly { url: string }[] }) {
  const tag = displayVersion(info.version)
  if (
    tag === info.version ||
    !("tag" in info) ||
    info.tag !== tag ||
    info.files?.length !== 1 ||
    info.files[0].url !== installer
  )
    throw new Error(`Invalid OpenCodeZ release for version ${info.version}`)
}
