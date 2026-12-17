import { expect, test } from "@playwright/test"
import type { ExperimentalModelGoStatusOutput } from "@opencode/client/promise"
import { holdRoute, NO_PROVIDER, provider } from "../utils/app"
import { mockWorkspace, openSession, openSettings } from "../utils/workspace"
import { dict as en } from "../../src/runtime/i18n/en"
import { dict as ar } from "../../src/runtime/i18n/ar"
import { dict as zh } from "../../src/runtime/i18n/zh"

test.use({ serviceWorkers: "block" })

type Status = ExperimentalModelGoStatusOutput["data"]
const updated = (goInvalidated = false) => ({
  id: "evt_" + crypto.randomUUID(),
  created: Date.now(),
  type: "model.updated" as const,
  data: { goInvalidated },
})

function catalog(go: boolean) {
  const result = provider({ id: "other", name: "Other model", cost: { input: 1, output: 1 } })
  if (!go) return result
  const models = provider({ id: "example", name: "Go example", cost: { input: 1, output: 1 } }).all[0]!.models
  result.all.push({ id: "opencode-go", name: "OpenCode Go", models })
  result.connected.push("opencode-go")
  return result
}

test("OpenCode Go retries in the same window with the current generation and recovers from offline", async ({
  page,
}) => {
  let status: Status = { status: "unavailable", generation: "first" }
  const requests: string[] = []
  const { settings, push } = await openSettings(page, {
    name: "Go recovery",
    provider: () => (status.status === "confirmed" || status.status === "stale" ? catalog(true) : NO_PROVIDER),
    goStatus: () => status,
    retryGo: (generation) => {
      requests.push(generation)
      return { status: "checking", generation }
    },
  })
  await settings.getByRole("tab", { name: "Models", exact: true }).click()
  await expect(settings.getByText(en["model.go.unavailable"])).toBeVisible()
  const retry = settings.getByRole("button", { name: en["common.retry"], exact: true })
  await retry.click()
  await expect(settings.getByText(en["model.go.checking"])).toBeVisible()
  await expect.poll(() => requests).toEqual(["first"])
  status = { status: "unauthorized", generation: "second", storageError: true }
  await push([updated()])
  await expect(settings.getByText(en["model.go.unauthorized"])).toBeVisible()
  await expect(settings.getByText(en["model.go.storageError"])).toBeVisible()
  await retry.click()
  await expect.poll(() => requests).toEqual(["first", "second"])
  status = { status: "confirmed", generation: "second" }
  await push([updated()])
  await expect(settings.getByRole("switch", { name: "Go example", exact: true })).toBeVisible()
  await expect(retry).toHaveCount(0)
  status = { status: "stale", generation: "second", confirmedAt: Date.UTC(2026, 1, 2) }
  await push([updated()])
  await expect(settings.getByText(/Showing models last confirmed on .*2026/)).toBeVisible()
  await expect(settings.getByRole("switch", { name: "Go example", exact: true })).toBeVisible()
})

for (const [locale, dict] of [
  ["zh", zh],
  ["ar", ar],
] as const) {
  test("OpenCode Go empty list uses English fallback in " + locale, async ({ page }) => {
    await mockWorkspace(page, {
      name: "Go empty",
      provider: NO_PROVIDER,
      seed: { locale },
      goStatus: () => ({ status: "confirmed", generation: "empty" }),
    })
    await page.goto("/settings")
    const settings = page.getByTestId("settings-screen")
    await settings.getByRole("tab", { name: dict["settings.models.title"], exact: true }).click()
    await expect(settings.getByText(en["model.go.empty"])).toBeVisible()
  })
}

for (const failure of [500, 503, "offline"] as const) {
  test("OpenCode Go can retry a status read after " + failure, async ({ page }) => {
    let failed = true
    const { settings } = await openSettings(page, {
      name: "Go transport",
      provider: NO_PROVIDER,
      goStatusFailure: () => (failed ? failure : undefined),
      goStatus: () => ({ status: "confirmed", generation: "first" }),
    })
    await settings.getByRole("tab", { name: "Models", exact: true }).click()
    await expect(settings.getByText(en["model.go.unavailable"])).toBeVisible()
    failed = false
    await settings.getByRole("button", { name: en["common.retry"], exact: true }).click()
    await expect(settings.getByText(en["model.go.empty"])).toBeVisible()
  })
}

for (const fallback of ["empty404", "json404", "html"] as const) {
  test("OpenCode Go missing status endpoint leaves existing servers usable with " + fallback, async ({ page }) => {
    const { settings } = await openSettings(page, {
      name: "Go old server",
      provider: catalog(false),
      goStatus: fallback,
    })
    const response = page.waitForResponse(
      (res) => res.request().method() === "GET" && res.url().includes("/model/go/status"),
    )
    await settings.getByRole("tab", { name: "Models", exact: true }).click()
    expect((await response).status()).toBe(fallback === "html" ? 200 : 404)
    await expect(settings.getByRole("switch", { name: "Other model", exact: true })).toBeVisible()
    await expect(settings.getByText(en["model.go.unavailable"])).toHaveCount(0)
  })
}
for (const surface of ["settings", "picker"]) {
  for (const reason of ["revocation", "switch"]) {
    test(
      "OpenCode Go hides revoked models before the delayed list in " + surface + " on " + reason,
      async ({ page }) => {
        let status: Status = { status: "confirmed", generation: "old" }
        const input = {
          name: "Go account",
          provider: () => catalog(status.status === "confirmed"),
          goStatus: () => status,
        }
        const { push } = surface === "picker" ? await openSession(page, input) : await openSettings(page, input)
        if (surface === "picker")
          await page.locator('[data-component="composer"] [data-action="composer-model"]').click()
        else await page.getByRole("tab", { name: "Models", exact: true }).click()
        const panel =
          surface === "picker"
            ? page.getByRole("dialog", { name: "Select model" })
            : page.getByTestId("settings-screen")
        const go = panel.getByText("Go example", { exact: true })
        await expect(go.first()).toBeVisible()
        // Hold this surface's list only. Blocking every catalog in a window exhausts Chromium's connection pool.
        const held = await holdRoute(
          page,
          (url) =>
            url.pathname === "/api/model" &&
            (url.searchParams.get("includeDisabled") === "true") === (surface === "settings"),
        )
        try {
          // An ordinary switch update must not unmount a Go switch while the next click is pending.
          const row = await go.first().elementHandle()
          await push([updated()])
          await held.arrived
          expect(await row?.evaluate((item) => item.isConnected)).toBe(true)
          status = { status: "checking", generation: "new" }
          if (reason === "switch") {
            await push([
              {
                id: "evt_switch_go",
                created: Date.now(),
                type: "credential.switched",
                data: { integrationID: "opencode-go", credentialID: "cred_new" },
              },
            ])
          } else await push([updated(true)])
          await expect(panel.getByText(en["model.go.checking"])).toBeVisible()
          await expect(go).toHaveCount(0)
          status = { status: "unauthorized", generation: "new" }
          await push([updated()])
          await expect(panel.getByText(en["model.go.unauthorized"])).toBeVisible()
          await expect(go).toHaveCount(0)
          await expect(panel.getByText("Other model", { exact: true }).first()).toBeVisible()
        } finally {
          held.release()
        }
      },
    )
  }
}
