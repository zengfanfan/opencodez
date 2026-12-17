// Electron and Windows need numeric versions. Reserve two decimal places for the fork revision.
export function releaseVersion(tag: string) {
  const match = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)z([1-9]\d?)$/.exec(tag)
  if (!match) throw new Error("Expected a release tag like v2.3.2z1 (revision 1–99)")
  const [, major, minor, patch, revision] = match
  const parts = [Number(major), Number(minor), Number(patch) * 100 + Number(revision)]
  if (parts.some((part) => part > 65535)) throw new Error("Version exceeds Windows version limits")
  return parts.join(".")
}

export function displayVersion(version: string) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)
  if (!match) return version
  const [, major, minor, build] = match
  const revision = Number(build) % 100
  if (!revision) return version
  return `v${major}.${minor}.${Math.floor(Number(build) / 100)}z${revision}`
}
