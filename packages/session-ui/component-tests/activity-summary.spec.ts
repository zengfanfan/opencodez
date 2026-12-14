import { expect, story } from "../../stories/playwright/story"

for (const next of [false, true]) {
  story(`keeps failures visible and calls ordered in a narrow ${next ? "new" : "current"} activity group`, async ({
    mount,
  }) => {
    const root = await mount("activity-summary--narrow", { args: { next }, globals: { locale: next ? "zh" : "en" } })
    const failed = root.getByRole("region", { name: "Failure" })
    const success = root.getByRole("region", { name: "Success" })
    const trigger = failed.getByRole("button")
    const indicator = '[data-slot="basic-tool-tool-indicator"] use'
    const search = "#opencode-v2-icon-magnifying-glass-menu"
    await expect(trigger.locator(indicator)).toHaveAttribute("href", "#opencode-v2-icon-bullet-list")
    const badge = failed.locator('[data-slot="tool-group-failures"]')
    await expect(trigger).toHaveAttribute("aria-expanded", "false")
    await expect(success.getByRole("button")).toHaveAttribute("aria-expanded", "false")
    await expect(success.locator('[data-slot="tool-group-failures"]')).toHaveCount(0)
    await expect(badge).toHaveText(next ? "失败 ×1" : "Failed ×1")
    await expect(badge).toBeInViewport({ ratio: 1 })
    expect(
      await badge.evaluate((node) => {
        const row = node.closest("section")!.getBoundingClientRect()
        const box = node.getBoundingClientRect()

        return box.left >= row.left && box.right <= row.right && node.scrollWidth <= node.clientWidth
      }),
    ).toBe(true)

    await expect(trigger).toContainText(next ? "2 次搜索" : "Grep ×2")
    await trigger.click()
    const list = failed.locator('[data-component="context-tool-group-list"]')
    await expect(list).toBeVisible()
    // Two searches render as separate rows, three as a disclosure with the same icon.
    await expect(list.locator(indicator).nth(0)).toHaveAttribute("href", search)
    await expect(list.locator(indicator).nth(1)).toHaveAttribute("href", search)
    await expect(badge).toHaveCount(0)
    await success.getByRole("button").click()
    const run = success.getByRole("button", { name: /Grep.*×3/ })
    await expect(run).toHaveAttribute("aria-expanded", "false")
    await expect(run.locator(indicator)).toHaveAttribute("href", search)
    await run.click()
    await expect(success.locator('[data-slot="search-run"]')).toHaveText(/alpha[\s\S]*beta[\s\S]*gamma/)
    await run.click()
    await expect(success.locator('[data-slot="search-run"]')).toBeHidden()
    await expect(list).toHaveText(/alpha[\s\S]*beta[\s\S]*node check\.js/)
  })
}
