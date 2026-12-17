import { $ } from "bun"
import { lstat, mkdir, rename, rm, rmdir } from "node:fs/promises"
import path from "node:path"
import { displayVersion, releaseVersion } from "../../packages/util/src/opencodez"
import { writeManifest } from "./manifest"
import { product } from "../../packages/desktop/src/shared/product"

const root = path.resolve(import.meta.dir, "../..")
const desktop = path.join(root, "packages/desktop")
const repo = "https://api.github.com/repos/zengfanfan/opencodez"

// The existing build scripts replace these paths. Refuse to overwrite earlier builds.
const outputs = [
  "packages/cli/dist",
  "packages/cli/.cache/bun-app-archive.bin",
  "packages/app/dist",
  "packages/desktop/resources/icons",
  `packages/desktop/resources/${product.id}.metainfo.xml`,
  "packages/desktop/resources/opencode-cli.exe",
  "packages/desktop/resources/opencode-cli.version",
  "packages/desktop/out",
  "packages/desktop/dist",
  "dist/desktop",
]

export async function checkOutputs(dir: string, extra: string[] = []) {
  const conflicts = []
  for (const output of [...outputs, ...extra]) {
    const file = path.join(dir, output)
    const found = await lstat(file).catch((error) => {
      if (error.code !== "ENOENT") throw error
    })
    if (found) conflicts.push(file)
  }
  if (conflicts.length) throw new Error(`Existing output: ${conflicts.join(", ")}`)
}

export function checkVersion(tag: string, previous: string) {
  const version = releaseVersion(tag)
  if (releaseVersion(displayVersion(previous)) !== previous) throw new Error("Invalid previous version")
  if (Bun.semver.order(version, previous) <= 0) throw new Error("Release version must increase")
}

export async function checkReleases(tag: string) {
  // Only a successful list with no stable entries establishes a first release.
  let checkedManifest = false
  for (let page = 1; ; page++) {
    const response = await fetch(`${repo}/releases?per_page=100&page=${page}`, { signal: AbortSignal.timeout(30000) })
    if (!response.ok) throw new Error(`GitHub release check failed: ${response.status}`)
    const releases = await response.json()
    if (!Array.isArray(releases)) throw new Error("Invalid GitHub release list")
    for (const release of releases) {
      if (release.tag_name === tag) throw new Error(`Release already exists: ${tag}`)
      if (release.draft || release.prerelease) continue
      const expected = releaseVersion(release.tag_name)
      checkVersion(tag, expected)
      if (checkedManifest) continue
      const manifest = await fetch(
        "https://github.com/zengfanfan/opencodez/releases/latest/download/latest.yml",
        { signal: AbortSignal.timeout(30000) },
      )
      if (!manifest.ok) throw new Error(`Cannot read update manifest for ${release.tag_name}`)
      const data = Bun.YAML.parse(await manifest.text())
      if (!data || typeof data !== "object" || !("version" in data) || typeof data.version !== "string")
        throw new Error("Missing version in the latest release manifest")
      checkVersion(tag, data.version)
      checkedManifest = true
    }
    if (releases.length < 100) return
  }
}

async function build(tag: string) {
  const version = releaseVersion(tag)
  process.chdir(root)
  await checkOutputs(root, [`dist/${tag}`])
  const commit = (await $`git rev-parse HEAD`.text()).trim()
  if ((await $`git status --porcelain`.text()).trim()) throw new Error("Build from a clean checkout")
  if ((await $`git tag --list ${tag}`.text()).trim()) throw new Error("Tag already exists locally")
  await checkReleases(tag)
  const remote = await $`git ls-remote --refs https://github.com/zengfanfan/opencodez.git refs/tags/${tag}`.text()
  if (remote.trim()) throw new Error("Tag already exists remotely")

  const target = path.join(root, "dist", tag)
  await mkdir(path.dirname(target), { recursive: true })
  const lock = path.join(root, "dist", ".opencodez-build")
  await mkdir(lock)
  try {
    await checkOutputs(root, [`dist/${tag}`])
    await packageDesktop(tag, version, commit, target, lock)
  } finally {
    await rmdir(lock)
  }
}

async function packageDesktop(tag: string, version: string, commit: string, target: string, lock: string) {
  const staged = path.join(lock, "app")
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    OPENCODE_CHANNEL: "latest",
    OPENCODE_VERSION: version,
    OPENCODE_TARGET: "windows-x64",
  }
  delete env.OPENCODE_DESKTOP_APP
  const installer = `${product.installer}-x64.exe`
  const assets = path.join(lock, "assets")
  try {
    await $`bun run script/build.ts --skip-install`
      .cwd(path.join(root, "packages/cli"))
      .env({ ...env, OPENCODE_TARGET: "windows-x64-baseline" })
    await $`bun run build`.cwd(desktop).env(env)
    await $`bun run pack`.cwd(desktop).env(env)
    // The second pack removes dist/desktop before invoking NSIS.
    await rename("dist/desktop/app", staged)
    const resources = path.join(staged, "resources")
    if (!(await Bun.file(path.join(staged, product.name + ".exe")).exists()) ||
        await Bun.file(path.join(staged, "OpenCode.exe")).exists() ||
        !(await Bun.file(path.join(resources, "icons/icon.ico")).exists()))
      throw new Error("Invalid OpenCodeZ executable or tray icon")
    const cliVersion = await Bun.file(path.join(resources, "opencode-cli.version")).text()
    if (cliVersion.trim() !== version) throw new Error("Bundled CLI version mismatch")
    const config = Bun.YAML.parse(await Bun.file(path.join(resources, "app-update.yml")).text())
    if (
      !config || typeof config !== "object" ||
      !("repo" in config) || config.repo !== "opencodez" ||
      !("owner" in config) || config.owner !== "zengfanfan" ||
      !("provider" in config) || config.provider !== "github" ||
      !("channel" in config) || config.channel !== "latest" ||
      !("updaterCacheDirName" in config) || config.updaterCacheDirName !== "opencodez-updater"
    )
      throw new Error("Unexpected desktop update feed")
    await $`bun run pack`.cwd(desktop).env({ ...env, OPENCODE_DESKTOP_APP: staged })
    if ((await $`git rev-parse HEAD`.text()).trim() !== commit || (await $`git status --porcelain`.text()).trim())
      throw new Error("Checkout changed during build")
    await writeManifest(path.join(root, "dist/desktop", installer), version)
    await rename("dist/desktop", assets)
    const blockmap = path.join(desktop, "dist", installer + ".blockmap")
    if (await Bun.file(blockmap).exists()) await rename(blockmap, path.join(assets, installer + ".blockmap"))
    await rename(assets, target)
    console.log({ tag, version, commit, target })
  } finally {
    for (const output of [...outputs, staged, assets]) await rm(path.resolve(root, output), { recursive: true, force: true })
  }
}

if (import.meta.main) await build(process.argv[2] ?? "")
