import { mkdir, mkdtemp, rename, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import { join } from "node:path"

// Use the same resource editor as the pinned Windows packager.
const { NtExecutable, NtExecutableResource, Resource, Data } = createRequire(require.resolve("app-builder-lib"))("resedit")

export function brandWindowsElectron(binary: ArrayBuffer, icon: ArrayBuffer) {
  const exe = NtExecutable.from(binary, { ignoreCert: true })
  const resources = NtExecutableResource.from(exe)
  const [version] = Resource.VersionInfo.fromEntries(resources.entries)
  const [group] = Resource.IconGroupEntry.fromEntries(resources.entries)
  for (const language of version.getAllLanguagesForStringValues()) {
    version.setStringValues(language, { FileDescription: "OpenCode Dev", ProductName: "OpenCode Dev" })
  }
  version.outputToResourceEntries(resources.entries)
  const images = Data.IconFile.from(icon).icons.map(({ data }: { data: unknown }) => data)
  Resource.IconGroupEntry.replaceIconsForResource(resources.entries, group.id, group.lang, images)
  resources.outputResource(exe)
  return exe.generate()
}

export async function prepareWindowsElectron() {
  // Extract Electron's verified distribution to a private directory. Never edit the shared runtime.
  const electron = createRequire(require.resolve("electron"))
  const { version } = electron("./package.json")
  const icon = await Bun.file(join(import.meta.dirname, "../icons/dev/icon.ico")).arrayBuffer()
  const hash = new Bun.CryptoHasher("sha256")
    .update(version)
    .update(process.arch)
    .update(icon)
    .update(await Bun.file(import.meta.filename).text())
    .digest("hex")
    .slice(0, 16)
  const cache = join(import.meta.dirname, "../.cache/opencode-dev")
  const root = join(cache, hash)
  // Electron checks this exact basename to decide whether app.isPackaged is false.
  const executable = join(root, "electron.exe")
  if (await Bun.file(executable).exists()) return executable

  const archive = await electron("@electron/get").downloadArtifact({
    version,
    artifactName: "electron",
    platform: "win32",
    arch: process.arch,
    checksums: electron("./checksums.json"),
  })
  await mkdir(cache, { recursive: true })
  const stage = await mkdtemp(join(cache, "stage-"))
  try {
    await electron("@electron-internal/extract-zip").default(archive, { dir: stage })
    const target = join(stage, "electron.exe")
    await Bun.write(target, brandWindowsElectron(await Bun.file(target).arrayBuffer(), icon))
    // Publish only a complete runtime, even if two dev launches race.
    await rename(stage, root).catch(async (error) => {
      if (!(await Bun.file(executable).exists())) throw error
    })
    return executable
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
