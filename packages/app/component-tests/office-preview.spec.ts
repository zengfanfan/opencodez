import { expect, sourceURL, story } from "../../stories/playwright/story"
import { documentSpacingDocx } from "./office-fixture"

const source = (path: string) => sourceURL(new URL(path, import.meta.url))

const modules = {
  fixture: source("./plugin-host.fixture.tsx"),
  definition: source("../../gui-plugins/src/microsoft-office/index.ts"),
  renderer: source("../../gui-plugins/src/microsoft-office/renderer.tsx"),
}

story("an open Word preview updates its page count when the language changes", async ({ mount, page }) => {
  await mount("ui-line-comment--editor")

  const host = await page.evaluateHandle(async ({ modules, docx }) => {
    const [{ mountOfficePreview }, { default: definition }, { default: renderer }] = await Promise.all([
      import(modules.fixture),
      import(modules.definition),
      import(modules.renderer),
    ])

    return mountOfficePreview(
      { ...definition, id: "microsoft-office", windowEntry: async () => ({ default: renderer }) },
      Uint8Array.fromBase64(docx),
    )
  }, { modules, docx: documentSpacingDocx })

  try {
    const details = page.getByRole("status", { name: "File details", exact: true })
    const word = page.getByRole("group", { name: "Page 1", exact: true })

    await expect(details).toHaveText("1 page")
    await expect(word.getByText("Document spacing", { exact: true })).toBeVisible()
    const original = await word.locator("canvas").elementHandle()

    await host.evaluate((preview) => preview.setLocale("zh"))

    await expect(details).toHaveText("1 页")
    await expect(page.getByRole("group", { name: "第 1 页", exact: true })).toBeVisible()
    expect(await original?.evaluate((canvas) => canvas.isConnected)).toBe(true)
  } finally {
    await host.evaluate((preview) => preview.unmount())
    await host.dispose()
  }
})
