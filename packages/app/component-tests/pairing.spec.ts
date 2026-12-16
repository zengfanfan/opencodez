import { expect, story } from "../../stories/playwright/story"

story("the pairing code timer uses the application's language", async ({ mount, page }) => {
  await mount("app-dialog-pair-device--ready", { globals: { locale: "fa" } })
  const dialog = page.getByRole("dialog", { name: "جفت‌سازی دستگاه", exact: true })
  await expect(dialog.getByRole("timer")).toHaveText(/[۰-۹]+:[۰-۹]{2}/)
})

story("the connect screen can retry a failed health check after scanning a one-time QR code", async ({ mount }) => {
  const component = await mount("app-connect-to-server--retry-after-scan")
  await component.getByRole("button", { name: "Read fixture QR code" }).click()
  await expect(component.getByRole("alert")).toHaveText(
    "Could not connect. Check the server address and password, then try again.",
  )
  await expect(component.getByLabel("Pairing link", { exact: true })).toHaveValue(
    "https://build.example.test/auth/connect/example",
  )

  await component.getByRole("button", { name: "Connect", exact: true }).click()
  await expect(component.getByRole("status")).toHaveText("Connected to https://build.example.test in this preview.")
})

story("a Keep screen active read that fails offers Try again and keeps the switch enabled", async ({ mount, page }) => {
  // The page reads three more times, 1, 2 and 4 seconds apart, before it shows the failure.
  await page.clock.install()
  const component = await mount("plugins-pairing--screen-setting-fails")
  const toggle = component.getByRole("switch", { name: "Keep screen active", exact: true })
  const error = component.getByRole("alert").filter({ hasText: "Could not update the screen activity setting." })
  const retry = component.getByRole("button", { name: "Try again", exact: true })

  await expect(toggle).toBeDisabled()
  await page.clock.runFor(8_000)
  await expect(error).toBeVisible()
  await expect(toggle).toBeEnabled()
  await expect(toggle).not.toBeChecked()

  await retry.click()
  await expect(error).toHaveCount(0)
  await expect(retry).toHaveCount(0)
  await expect(toggle).toBeEnabled()

  await toggle.focus()
  await toggle.press("Space")
  await expect(toggle).toBeChecked()
  await expect(toggle).toBeEnabled()
})

story("local pairing offers a link without enabling remote access", async ({ mount, page }) => {
  const component = await mount("plugins-pairing--first-pairing")
  const remote = component.getByRole("switch", { name: "Remote access", exact: true })

  await expect(remote).toBeEnabled()
  await component.getByRole("button", { name: "Pair device", exact: true }).click()
  const dialog = page.getByRole("dialog")

  await expect(dialog.getByRole("button", { name: "Copy link" })).toBeEnabled()
  await expect(dialog).toContainText("this computer only")
  await expect(dialog.getByRole("img", { name: "Pairing QR code" })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
  await expect(remote).not.toBeChecked()
})

story("LAN pairing stays independent of internet access and browser sign-out", async ({ mount, page }) => {
  const component = await mount("plugins-pairing--first-pairing")
  const button = (name: string) => component.getByRole("button", { name, exact: true })
  await expect(button("Open in browser")).toBeEnabled()
  await button("Copy address").click()
  await expect(button("Address copied")).toBeVisible()
  await button("Set up HTTPS").click()
  await component.getByRole("textbox", { name: "Certificate hostname or private IP" }).fill("workstation.local")
  await component.getByRole("textbox", { name: "Certificate chain file (.pem)" }).fill("/cert.pem")
  await component.getByRole("textbox", { name: "Private key file (.pem)" }).fill("/key.pem")
  await button("Enable LAN access").click()
  await button("Pair over LAN").click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("https://workstation.local:8443")
  await expect(dialog.getByRole("img", { name: "Pairing QR code" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
  await expect(component.getByRole("switch", { name: "Remote access" })).not.toBeChecked()
  await expect(component.getByText("Chrome · Windows")).toBeVisible()
  await button("Sign out").click()
  await button("Confirm sign out").click()
  await expect(component.getByText("Chrome · Windows")).toHaveCount(0)
  await button("Turn off LAN").click()
  await expect(button("Set up HTTPS")).toBeEnabled()
})

story("the internet action uses only the selected tunnel while local links stay local", async ({ mount, page }) => {
  const component = await mount("plugins-pairing--remote-on")
  const dialog = page.getByRole("dialog")
  await component.getByRole("button", { name: "Pair over internet" }).click()
  await expect(dialog).toContainText("https://pairing.invalid")
  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
  await component.getByRole("button", { name: "Pair device", exact: true }).click()
  await expect(dialog).toContainText("this computer only")
  await expect(dialog.getByRole("img", { name: "Pairing QR code" })).toHaveCount(0)
})
