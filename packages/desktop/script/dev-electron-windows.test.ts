import { expect, test } from "bun:test"
import { createRequire } from "node:module"
import { join } from "node:path"
import { brandWindowsElectron } from "./dev-electron-windows"

const { NtExecutable, NtExecutableResource, Resource, Data } = createRequire(require.resolve("app-builder-lib"))("resedit")

test("Windows dev branding replaces the process name and every icon size while retaining the Electron version", async () => {
  // Exercise a real PE resource table without loading a full Electron distribution in the unit suite.
  const exe = NtExecutable.createEmpty()
  const resources = NtExecutableResource.from(exe)
  const language = { lang: 1033, codepage: 1200 }
  const version = Resource.VersionInfo.createEmpty()
  version.setStringValues(language, { ProductName: "Electron", FileDescription: "Electron", FileVersion: "1.2.3" })
  version.outputToResourceEntries(resources.entries)
  const icon = await Bun.file(join(import.meta.dirname, "../icons/dev/icon.ico")).arrayBuffer()
  const images = Data.IconFile.from(icon).icons
  Resource.IconGroupEntry.replaceIconsForResource(resources.entries, 1, language.lang, [images[0].data])
  resources.outputResource(exe)

  const branded = brandWindowsElectron(exe.generate(), icon)
  const { entries } = NtExecutableResource.from(NtExecutable.from(branded))
  expect(Resource.VersionInfo.fromEntries(entries)[0].getStringValues(language)).toMatchObject({
    ProductName: "OpenCode Dev",
    FileDescription: "OpenCode Dev",
    FileVersion: "1.2.3",
  })
  const actual = Resource.IconGroupEntry.fromEntries(entries)[0].getIconItemsFromEntries(entries)
  expect(actual).toHaveLength(images.length)
  for (const [index, image] of actual.entries()) {
    expect(new Uint8Array(image.bin)).toEqual(new Uint8Array(images[index].data.bin))
  }
})
