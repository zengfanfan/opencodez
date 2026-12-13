import { expect, story } from "../../stories/playwright/story"

story("keeps the error accent on the warning and summary while expanded details use body text", async ({ mount }) => {
  const root = await mount("components-tool-error-card--all")
  const card = root.locator('[data-kind="tool-error-card"][data-tool="patch"]')
  const summary = card.locator('[data-slot="tool-error-card-summary"]')
  await expect(summary).toHaveText("Verification failed")
  const accent = await summary.evaluate((node) => getComputedStyle(node).color)
  const body = await card.evaluate((node) => getComputedStyle(node).color)
  expect(accent).not.toBe(body)

  await card.locator('[data-slot="collapsible-trigger"]').click()
  const details = card.locator('[data-slot="card-description"]')
  await expect(details).toBeVisible()
  await expect(details).toHaveCSS("color", body)
  await expect(card.locator('[data-component="tool-error-card-icon"] [data-slot="icon-svg"]')).toHaveCSS("color", accent)
})
