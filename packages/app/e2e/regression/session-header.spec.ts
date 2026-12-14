import type { SessionMessageInfo } from "@opencode/client/promise"
import { expect, test, type Page } from "@playwright/test"
import { REMOTE_SERVER, provider, seed, sessionHref } from "../utils/app"
import { fixture, mockStressTimeline } from "../utils/session-fixture"
import { reviewTabs } from "../utils/side-panel"
import { chooseUserMessageAction } from "../utils/timeline"
import { expectSessionTitle } from "../utils/waits"
import { mockRemoteServer, mockWorkspace, openSession } from "../utils/workspace"

const tabs = (page: Page) => page.locator('[data-slot="titlebar-tabs"] a')

// The product now starts in Cozy; this suite asserts the top tab strip.
test.beforeEach(async ({ page }) => {
  await seed(page, { settings: { appearance: { tabLayout: "horizontal" } } })
})

for (const direction of ["ltr", "rtl"] as const) {
  test(`session header groups controls and exposes session details in ${direction}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockStressTimeline(page)
    await seed(page, {
      tabs: [fixture.sourceID, fixture.targetID],
      settings: { general: { showStatus: true } },
    })
    await page.goto(sessionHref(fixture.targetID))
    const header = page.locator("[data-session-title]")
    const project = header.locator('[data-slot="session-location-trigger"]')
    const review = page.getByRole("button", { name: "Toggle review", exact: true })
    const details = header.getByRole("button", { name: "Session details", exact: true })
    await expect(header.getByRole("heading")).toHaveText(fixture.expected.targetTitle)
    await page.evaluate((direction) => document.documentElement.setAttribute("dir", direction), direction)
    await expect(review).toBeVisible()
    await expect(details).toBeVisible()
    const options = header.getByRole("button", { name: "More options", exact: true })
    await expect(options).toBeVisible()
    await expect(page.locator('[data-slot="titlebar-v2"]').getByRole("button", { name: "Status" })).toHaveCount(0)
    const titleBounds = await header.getByRole("heading").boundingBox()
    expect(titleBounds).not.toBeNull()

    // Every control in the header highlights the same 28px band on hover.
    const heights = await Promise.all(
      [project, header.getByRole("heading"), options, details, review].map(
        async (control) => (await control.boundingBox())?.height,
      ),
    )

    expect(heights).toEqual([28, 28, 28, 28, 28])

    for (const editing of [false, true]) {
      if (editing) {
        await header.getByRole("heading").click()
        await expect(header.getByRole("textbox")).toHaveValue(fixture.expected.targetTitle)
        await expect(header.getByRole("textbox")).toBeFocused()
      }

      await expect(header.locator('[data-slot="session-title-child"]')).toHaveCSS("padding-left", "4px")
      await expect(header.locator('[data-slot="session-title-child"]')).toHaveCSS("padding-right", "4px")
      await expect
        .poll(async () => {
          const [icon, title, sidebar, summary] = await Promise.all(
            [project, header.locator('[data-slot="session-title-child"]'), review, details].map((control) =>
              control.boundingBox(),
            ),
          )

          if (!icon || !title || !sidebar || !summary || !titleBounds) return false

          if (Math.abs(title.y - titleBounds.y) > 0.5 || Math.abs(title.height - titleBounds.height) > 0.5) return false

          return direction === "ltr"
            ? title.x > icon.x + icon.width &&
                title.x + title.width <= summary.x &&
                summary.x + summary.width <= sidebar.x
            : icon.x > title.x + title.width &&
                summary.x + summary.width <= title.x &&
                sidebar.x + sidebar.width <= summary.x
        })
        .toBe(true)
    }

    await header.getByRole("textbox").press("Escape")
    await expect(header.getByRole("heading")).toHaveText(fixture.expected.targetTitle)

    // The header stays one row at every width.
    for (const width of [900, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      await expect
        .poll(async () => {
          const [location, title, summary, sidebar] = await Promise.all(
            [project, header.getByRole("heading"), details, review].map((control) => control.boundingBox()),
          )

          if (!location || !title || !summary || !sidebar) return false
          const middle = (box: { y: number; height: number }) => box.y + box.height / 2

          return (
            Math.abs(middle(location) - middle(title)) <= 0.5 &&
            Math.abs(middle(summary) - middle(sidebar)) <= 0.5 &&
            Math.abs(summary.height - sidebar.height) <= 0.5
          )
        })
        .toBe(true)

      const screenshot = test.info().outputPath(`header-${width}.png`)
      await page.screenshot({ path: screenshot })
      await test.info().attach(`header-${width}`, { path: screenshot, contentType: "image/png" })
    }

    await review.click()
    await expect(review).toHaveAttribute("aria-expanded", "true")
    await expect(page.locator("#review-panel")).toBeVisible()
    await review.click()
    await expect(review).toHaveAttribute("aria-expanded", "false")

    await options.click()
    const actions = page.getByRole("menu").filter({ has: page.getByRole("menuitem", { name: "Rename", exact: true }) })
    await expect(actions.getByRole("menuitem")).toHaveText(["Rename", "Export…", "Delete…"])
    await expect(actions.locator("svg")).toHaveCount(0)
    await actions.getByRole("menuitem", { name: "Rename", exact: true }).click()
    await expect(header.getByRole("textbox")).toBeFocused()
    await header.getByRole("textbox").press("Escape")

    await details.click()
    const menu = page.getByRole("dialog", { name: "Session details", exact: true })
    await expect(menu.getByRole("heading", { name: "Extensions", exact: true })).toBeVisible()
    await expect(menu.getByRole("button", { name: "MCP", exact: true })).toBeVisible()
    await expect(menu.getByRole("button", { name: "Plugins", exact: true })).toBeVisible()
    await expect(menu).not.toContainText(fixture.project.name)
    await expect(menu.getByText("No changes", { exact: true })).toHaveCount(0)
    await expect(details.locator('use[href="#opencode-v2-icon-window-analytics"]')).toHaveCount(1)

    await page.keyboard.press("Escape")
    await expect(menu).toBeHidden()
  })
}

// A frameless desktop window moves when its titlebar row is dragged. The session header continues that row through one
// area over the empty gap between the title and the actions, so no control sits under it.
for (const direction of ["ltr", "rtl"] as const) {
  test(`the desktop session header drags the window from the gap after the title in ${direction}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockStressTimeline(page)
    await page.goto(
      `/e2e/utils/windows-menu.html?${new URLSearchParams({ server: fixture.serverKey, path: sessionHref(fixture.targetID, "sidecar") })}`,
    )
    const header = page.locator("[data-session-title]")
    const area = page.locator('[data-slot="session-header-drag"]')
    const options = header.getByRole("button", { name: "More options", exact: true })
    const actions = header.locator(".session-header-actions")
    await expect(header.getByRole("heading")).toHaveText(fixture.expected.targetTitle)
    await page.evaluate((direction) => document.documentElement.setAttribute("dir", direction), direction)
    await expect(area).toHaveCSS("app-region", "drag")
    await expect(page.locator('[data-slot="shell-drag-inset"]')).toHaveCSS("app-region", "drag")

    const gap = header.locator('[data-slot="session-header-gap"]')

    const aligned = async () => {
      const [box, space, end, start, row] = await Promise.all([
        area.boundingBox(),
        gap.boundingBox(),
        options.boundingBox(),
        actions.boundingBox(),
        header.locator(".session-header-layout").boundingBox(),
      ])

      if (!box || !space || !end || !start || !row) return false

      const between =
        direction === "ltr"
          ? space.x >= end.x + end.width && space.x + space.width <= start.x
          : space.x + space.width <= end.x && space.x >= start.x + start.width

      return (
        between &&
        Math.abs(box.x - space.x) <= 0.5 &&
        Math.abs(box.width - space.width) <= 0.5 &&
        Math.abs(box.y - row.y) <= 0.5 &&
        Math.abs(box.height - row.height) <= 0.5
      )
    }

    await expect.poll(aligned).toBe(true)

    // The area lives outside the timeline's scroller, so scrolling leaves it over the header.
    const timeline = page.locator('[data-slot="session-timeline-scroll"]')
    await timeline.hover()
    await page.mouse.wheel(0, -2000)
    await expect.poll(aligned).toBe(true)

    // The rename field takes the gap's place, so the area steps aside until the title is back.
    await header.getByRole("heading").click()
    await expect(header.getByRole("textbox")).toBeFocused()
    await expect(area).toBeHidden()
    await header.getByRole("textbox").press("Escape")
    await expect(area).toBeVisible()
  })
}

test("the web session header leaves window dragging to the browser", async ({ page }) => {
  await mockStressTimeline(page)
  await seed(page, { tabs: [fixture.targetID] })
  await page.goto(sessionHref(fixture.targetID))
  const header = page.locator("[data-session-title]")
  await expect(header.getByRole("heading")).toHaveText(fixture.expected.targetTitle)
  await expect(page.locator('[data-slot="session-header-drag"]')).toHaveCount(0)
  await expect(page.locator('[data-slot="shell-drag-inset"]')).toHaveCount(0)
})

test.describe("location", () => {
  const root = "C:/OpenCode/Location"
  const worktree = "C:/OpenCode/Worktrees/location/quiet-falcon"
  const trigger = (page: Page) => page.locator('[data-slot="session-location-trigger"]')

  const workspace = {
    name: "Location",
    directory: root,
    project: { sandboxes: [worktree] },
    sessions: [{ id: "ses_location", title: "Location session", directory: worktree }],
  }

  test("collapses the worktree name, then the project, and only then truncates the title", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.clock.install()
    await openSession(page, {
      ...workspace,
      sessions: [{ id: "ses_location", title: "Investigate session header layout regression", directory: worktree }],
    })
    const header = page.locator("[data-session-title]")
    const project = header.locator('[data-slot="session-location-project"]')
    const worktreeName = header.locator('[data-slot="session-location-worktree"]')
    const location = header.locator('[data-slot="session-location-trigger"]')
    const row = header.locator(".session-header-layout")
    const review = page.getByRole("button", { name: "Toggle review", exact: true })
    const tooltip = page.getByRole("tooltip")
    await expect(header.getByRole("button", { name: "More options", exact: true })).toBeVisible()
    await expect(project).toHaveText("Location")
    await expect(worktreeName).toHaveText("quiet-falcon")

    // Keep the viewport fixed: a pane can narrow a session independently of the window.
    for (const state of [
      { width: 1000, project: true, worktree: true, truncated: false },
      { width: 680, project: true, worktree: true, truncated: false },
      { width: 600, project: true, worktree: false, truncated: false },
      { width: 540, project: true, worktree: false, truncated: false },
      { width: 500, project: false, worktree: false, truncated: false },
      { width: 480, project: false, worktree: false, truncated: false },
      { width: 440, project: false, worktree: false, truncated: true },
      { width: 600, project: true, worktree: false, truncated: false },
      { width: 1000, project: true, worktree: true, truncated: false },
    ]) {
      await row.evaluate((element, width) => (element.style.inlineSize = `${width}px`), state.width)
      await expect(project).toBeVisible({ visible: state.project })
      await expect(worktreeName).toBeVisible({ visible: state.worktree })
      await expect(header.locator(".session-location-worktree-icon")).toBeVisible()
      await expect
        .poll(() => header.getByRole("heading").evaluate((element) => element.scrollWidth > element.clientWidth))
        .toBe(state.truncated)
      await expect(header.getByRole("button", { name: "More options", exact: true })).toBeInViewport()
      await header.getByRole("heading").hover()
      await location.hover()

      if (state.project && state.worktree) {
        // Advance past the shared tooltip delay, so absence is not just its initial waiting period.
        await page.clock.fastForward(500)
        await expect(tooltip).toBeHidden()
      }

      if (!state.project || !state.worktree) await expect(tooltip).toHaveText("Location / quiet-falcon")
      await expect
        .poll(() =>
          location.evaluate((element) => {
            const icon = element.querySelector(".session-location-worktree-icon")?.getBoundingClientRect()
            const bounds = element.getBoundingClientRect()

            const separator = element
              .closest(".session-header-location")
              ?.querySelector(':scope > [data-slot="session-title-separator"]')
              ?.getBoundingClientRect()

            const label = element.querySelector('[data-slot="session-location-worktree"]')

            const end = label?.checkVisibility({ checkVisibilityCSS: true })
              ? label.getBoundingClientRect().right
              : icon?.right

            return !!end && !!separator && Math.abs(bounds.right - end - 6) <= 0.5 && bounds.right <= separator.left
          }),
        )
        .toBe(true)
      await header.screenshot({ path: test.info().outputPath(`location-${state.width}.png`) })
    }

    // Find takes room from the title; the header refits around it.
    const search = header.locator('[data-component="timeline-search-bar"] input')
    await row.evaluate((element) => (element.style.inlineSize = "680px"))
    await page.keyboard.press("ControlOrMeta+f")
    await expect(search).toBeFocused()
    await header.screenshot({ path: test.info().outputPath("location-find-open.png") })
    await search.press("Escape")
    await expect(search).toHaveCount(0)
    await expect(project).toBeVisible()
    await header.screenshot({ path: test.info().outputPath("location-find-closed.png") })

    await row.evaluate((element) => element.style.removeProperty("inline-size"))
    await page.setViewportSize({ width: 1000, height: 900 })
    await review.click()
    await expect(review).toHaveAttribute("aria-expanded", "true")
    await expect(worktreeName).toBeHidden()
    await review.click()
    await expect(worktreeName).toBeVisible()

    // A title change must refit even when the session container itself never resizes.
    await row.evaluate((element) => (element.style.inlineSize = "500px"))
    await expect(project).toBeHidden()
    await header.getByRole("heading").click()
    await header.getByRole("textbox").fill("Short title")
    await expect(project).toBeVisible()
    await expect(worktreeName).toBeVisible()
    await header.getByRole("textbox").press("Escape")
    await expect(project).toBeHidden()
    await expect(location).toHaveAccessibleName("Location / quiet-falcon")
    await expect(location).not.toHaveAttribute("title")
    await location.hover()
    await expect(tooltip).toHaveText("Location / quiet-falcon")
    await page.screenshot({ path: test.info().outputPath("location-tooltip.png") })
    await location.click()
    await expect(page.locator('[data-slot="session-location-card"]')).toBeVisible()
    await expect(tooltip).toBeHidden()
    await page.keyboard.press("Escape")
    await expect(page.locator('[data-slot="session-location-card"]')).toBeHidden()
  })

  test("collapses to the project avatar when there is no worktree", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await openSession(page, {
      ...workspace,
      sessions: [{ id: "ses_location", title: "Investigate session header layout regression", directory: root }],
    })
    const header = page.locator("[data-session-title]")
    const location = header.locator('[data-slot="session-location-trigger"]')
    const project = location.locator('[data-slot="session-location-project"]')
    const row = header.locator(".session-header-layout")
    await expect(header.getByRole("button", { name: "More options", exact: true })).toBeVisible()
    await expect(location.locator(".session-location-worktree-icon")).toHaveCount(0)

    for (const width of [1000, 360, 1000]) {
      await row.evaluate((element, width) => (element.style.inlineSize = `${width}px`), width)
      await expect(project).toBeVisible({ visible: width === 1000 })
      await location.hover()

      if (width === 360) expect(await location.boundingBox()).toMatchObject({ width: 28, height: 28 })
      await header.screenshot({ path: test.info().outputPath(`project-${width}.png`) })
    }
  })

  test("names the project and worktree, and the card copies the full path", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"])
    await openSession(page, { ...workspace, vcs: { current: "", default: "main" } })
    await expect(trigger(page).locator('[data-slot="session-location-project"]')).toHaveText("Location")
    await expect(trigger(page).locator('[data-slot="session-location-worktree"]')).toHaveText("quiet-falcon")
    await expect(trigger(page)).not.toContainText("/")
    await expect(trigger(page).locator('svg:has(use[href="#opencode-v2-icon-outline-worktree"])')).toBeVisible()
    await trigger(page).click()
    const card = page.locator('[data-slot="session-location-card"]')
    const path = card.getByRole("menuitem", { name: worktree, exact: true })
    await expect(card.getByText("No branch", { exact: true })).toBeVisible()
    await expect(card.getByRole("menuitem", { name: "No branch", exact: true })).toHaveCount(0)
    await expect(path).toHaveText(worktree)
    await expect(card.getByRole("menuitem", { name: "Copy path", exact: true })).toHaveCount(0)
    // Select actual text on the first line, not the empty half of a wrapped path's bounding box.
    await path.locator("bdi").dblclick({ position: { x: 32, y: 8 } })
    await expect.poll(() => page.evaluate(() => window.getSelection()?.toString() ?? "")).not.toBe("")
    await path.press("Enter")
    const actions = page.getByRole("menu", { name: worktree, exact: true })
    await expect(actions.getByRole("menuitem", { name: "Copy path", exact: true })).toBeFocused()
    await page.screenshot({ path: test.info().outputPath("path-flyout.png"), animations: "disabled" })
    await actions.getByRole("menuitem", { name: "Copy path", exact: true }).click()
    await expect(card).toBeHidden()
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(worktree)
  })

  test("names another server only in the card, not the breadcrumb", async ({ page }) => {
    await mockWorkspace(page, { name: "Location", sessions: [] })
    await mockRemoteServer(page, {
      name: "apollo",
      directory: "/srv/remote/project",
      sessions: [
        {
          id: "ses_remote",
          title: "Remote session",
          directory: "/srv/remote/project",
          slug: "ses_remote",
          version: "dev",
          time: { created: 1, updated: 1 },
        },
      ],
    })
    await seed(page, { tabs: [{ session: "ses_remote", server: REMOTE_SERVER }] })
    await page.goto(sessionHref("ses_remote", REMOTE_SERVER))
    await expect(trigger(page).locator('[data-slot="session-location-project"]')).toHaveText("project")
    await expect(trigger(page)).not.toContainText("apollo")
    await trigger(page).click()
    await expect(page.locator('[data-slot="session-location-card"]').getByText("apollo", { exact: true })).toBeVisible()
  })

  test("copies the branch name and opens its worktree in the right-panel terminal", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"])
    await page.setViewportSize({ width: 1440, height: 900 })

    const { persistentPty } = await openSession(page, {
      ...workspace,
      vcs: (directory) => ({ current: directory === worktree ? "feature/branch-menu" : "main", default: "main" }),
      persistentPty: {},
    })

    await expect(page.getByRole("button", { name: "More options", exact: true })).toBeVisible()
    await trigger(page).click()
    const card = page.locator('[data-slot="session-location-card"]')
    const branch = card.getByRole("menuitem", { name: "feature/branch-menu", exact: true })
    await page.screenshot({ path: test.info().outputPath("branch-card.png"), animations: "disabled" })
    await branch.press("Enter")
    const actions = page.getByRole("menu", { name: "feature/branch-menu", exact: true })
    await expect(actions.getByRole("menuitem")).toHaveText(["Copy branch name", "Open in terminal"])
    await page.screenshot({ path: test.info().outputPath("branch-actions.png"), animations: "disabled" })
    await actions.getByRole("menuitem", { name: "Copy branch name", exact: true }).click()
    await expect(card).toBeHidden()
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("feature/branch-menu")

    await trigger(page).click()
    await branch.click()
    await actions.getByRole("menuitem", { name: "Open in terminal", exact: true }).click()
    await expect(card).toBeHidden()
    await expect.poll(() => persistentPty.created.map((item) => item.cwd)).toEqual([worktree])
    await expect.poll(() => persistentPty.sockets.length).toBe(1)
    persistentPty.output(persistentPty.created[0]!.id, "$ pwd\r\n" + worktree + "\r\n")
    const terminal = page.locator('[data-component="terminal"]')
    await expect(terminal).toHaveCSS("opacity", "1")
    await expect(terminal.locator("textarea")).toBeFocused()
    await expect
      .poll(async () => {
        const box = await terminal.boundingBox()
        const header = await page.locator("[data-session-title]").boundingBox()

        return !!box && !!header && box.x >= header.x + header.width
      })
      .toBe(true)
    await page.screenshot({ path: test.info().outputPath("branch-terminal.png"), animations: "disabled" })
  })

  for (const app of [
    { id: "vscode", label: "VS Code" },
    { id: "finder", label: "Finder" },
  ]) {
    test(`uses the selected ${app.label} app in the path submenu`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 })

      const mock = await mockWorkspace(page, {
        ...workspace,
        seed: {
          storage: {
            ...reviewTabs(worktree, "ses_location"),
            "opencode.global.dat:plugin.file.app": { app: app.id },
          },
        },
      })

      await page.goto(
        `/e2e/utils/windows-menu.html?${new URLSearchParams({
          server: mock.server,
          path: sessionHref("ses_location", "sidecar"),
          os: "macos",
          openApps: "1",
        })}`,
      )
      await expectSessionTitle(page, "Location session")
      await page.getByRole("button", { name: "Toggle review", exact: true }).click()
      // Opening review hands focus to the panel after its motion; let that finish before opening another menu.
      await expect(page.getByRole("complementary", { name: "Review and files", exact: true })).toBeFocused()
      await expect(page.getByRole("button", { name: `Open in ${app.label}`, exact: true })).toBeVisible()
      await trigger(page).click()
      await page.getByRole("menuitem", { name: worktree, exact: true }).click()
      const actions = page.getByRole("menu", { name: worktree, exact: true })

      if (app.id === "finder") {
        await expect(actions.getByRole("menuitem")).toHaveText(["Copy path", "Reveal in Finder"])

        return
      }

      await page.screenshot({ path: test.info().outputPath("path-open-app.png"), animations: "disabled" })
      await actions.getByRole("menuitem", { name: "Open in VS Code", exact: true }).click()
      await expect(page.getByLabel("Opened paths")).toHaveText(
        JSON.stringify([{ path: worktree, app: "Visual Studio Code" }]),
      )
    })
  }

  test("an app launch that never answers releases the Open in controls", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })

    const mock = await mockWorkspace(page, {
      ...workspace,
      seed: {
        storage: { ...reviewTabs(worktree, "ses_location"), "opencode.global.dat:plugin.file.app": { app: "vscode" } },
      },
    })

    // An editor that does not detach keeps its launch running until the user closes it.
    await page.goto(
      `/e2e/utils/windows-menu.html?${new URLSearchParams({
        server: mock.server,
        path: sessionHref("ses_location", "sidecar"),
        os: "macos",
        openApps: "1",
        holdOpen: "1",
      })}`,
    )
    await expectSessionTitle(page, "Location session")
    await page.getByRole("button", { name: "Toggle review", exact: true }).click()
    await expect(page.getByRole("complementary", { name: "Review and files", exact: true })).toBeFocused()
    // Control the launch timeout, not the page's initial focus and panel animation.
    await page.clock.install()
    const open = page.getByRole("button", { name: "Open in VS Code", exact: true })
    await open.click()
    await expect(page.getByLabel("Opened paths")).toContainText("Visual Studio Code")
    await expect(open).toBeDisabled()

    await page.clock.fastForward(10_000)
    await expect(open).toBeEnabled()
    await expect(page.getByText("Request failed", { exact: true })).toHaveCount(0)
  })

  test.describe("touch", () => {
    test.use({ hasTouch: true })

    test("shows the location bar under the mobile view tabs and opens path actions on tap", async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 })
      await openSession(page, workspace)
      const bar = page.locator('[data-slot="session-location-bar"]')
      await expect(bar.locator('[data-slot="session-location-worktree"]')).toHaveText("quiet-falcon")
      await bar.locator('[data-slot="session-location-trigger"]').click()
      await expect(page.locator('[data-slot="session-location-card"] [data-slot="session-location-path"]')).toHaveText(
        worktree,
      )
      await page.getByRole("menuitem", { name: worktree, exact: true }).tap()
      const actions = page.getByRole("menu", { name: worktree, exact: true })
      await expect(actions.getByRole("menuitem", { name: "Copy path", exact: true })).toBeVisible()
      await expect
        .poll(() =>
          actions.evaluate((element) => {
            const bounds = element.getBoundingClientRect()

            return (
              bounds.left >= 16 &&
              bounds.right <= innerWidth - 16 &&
              bounds.top >= 16 &&
              bounds.bottom <= innerHeight - 16
            )
          }),
        )
        .toBe(true)
      await page.screenshot({ path: test.info().outputPath("path-flyout-mobile.png"), animations: "disabled" })
    })
  })
})

test.describe("rename", () => {
  const heading = (page: Page, name: string) => page.getByRole("heading", { name, exact: true })
  // Rename requests (`PATCH /api/session/:id`); the mock stores the new title for later reads.
  const renames: { sessionID: string; body: unknown }[] = []

  test.beforeEach(async ({ page }) => {
    renames.length = 0
    page.on("request", (request) => {
      const match = new URL(request.url()).pathname.match(/^\/api\/session\/([^/]+)$/)

      if (request.method() === "PATCH" && match) renames.push({ sessionID: match[1]!, body: request.postDataJSON() })
    })
    await mockStressTimeline(page)
    await page.goto("/")
    await page.locator('[data-component="home-session-row"]').filter({ hasText: fixture.expected.targetTitle }).click()
    await expect(heading(page, fixture.expected.targetTitle)).toBeVisible()
  })

  for (const commit of ["Enter", "blur", "click outside"]) {
    test(`saves the session heading on ${commit}`, async ({ page }) => {
      await heading(page, fixture.expected.targetTitle).click()
      const input = page.locator('input[data-slot="session-title-child"]')
      await expect(input).toBeFocused()
      await input.fill("Renamed session")

      if (commit === "Enter") await input.press("Enter")

      if (commit === "blur") await input.press("Tab")

      if (commit === "click outside") await page.locator('[data-component="composer-editor"]').click()
      await expect(heading(page, "Renamed session")).toBeVisible()
      await expect(tabs(page).filter({ hasText: "Renamed session" })).toBeVisible()
      await expect.poll(() => renames).toEqual([{ sessionID: fixture.targetID, body: { title: "Renamed session" } }])
      await page.reload()
      await expect(heading(page, "Renamed session")).toBeVisible()
    })
  }

  for (const edit of [
    { name: "cancelled with Escape", value: "Discard this title", key: "Escape" },
    { name: "left empty", value: "   ", key: "Tab" },
  ]) {
    test(`keeps the session heading when the edit is ${edit.name}`, async ({ page }) => {
      await heading(page, fixture.expected.targetTitle).click()
      const input = page.locator('input[data-slot="session-title-child"]')
      await input.fill(edit.value)
      await input.press(edit.key)
      await expect(heading(page, fixture.expected.targetTitle)).toBeVisible()
      await page.reload()
      await expect(heading(page, fixture.expected.targetTitle)).toBeVisible()
      expect(renames).toEqual([])
    })
  }

  test("keeps the draft when saving the session heading fails", async ({ page }) => {
    await page.route("**/api/session/*", (route) =>
      route.request().method() === "PATCH"
        ? route.fulfill({ status: 500, headers: { "access-control-allow-origin": "*" } })
        : route.fallback(),
    )
    await heading(page, fixture.expected.targetTitle).click()
    const input = page.locator('input[data-slot="session-title-child"]')
    await input.fill("Retry this title")
    await input.press("Tab")
    await expect(page.getByText("Request failed", { exact: true })).toBeVisible()
    await expect(input).toBeEnabled()
    await expect(input).toHaveValue("Retry this title")
    await expect(tabs(page).filter({ hasText: fixture.expected.targetTitle })).toBeVisible()
  })

  test("renames and closes the session tab from its context menu", async ({ page }) => {
    const tab = tabs(page).filter({ hasText: fixture.expected.targetTitle })
    await tab.click({ button: "right" })
    await expect(page.getByRole("menuitem", { name: "Rename", exact: true })).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(page.getByRole("menuitem", { name: "Rename", exact: true })).toBeHidden()
    await expect(tab).toBeFocused()
    await tab.press("Shift+F10")
    await page.getByRole("menuitem", { name: "Rename", exact: true }).click()
    const input = page.locator('[data-slot="tab-title"][contenteditable="plaintext-only"]')
    await expect(input).toBeFocused()
    await input.fill("Renamed from tab")
    await input.press("Enter")
    await expect(heading(page, "Renamed from tab")).toBeVisible()
    await expect.poll(() => renames).toEqual([{ sessionID: fixture.targetID, body: { title: "Renamed from tab" } }])
    await page.reload()
    await expect(heading(page, "Renamed from tab")).toBeVisible()
    const renamed = tabs(page).filter({ hasText: "Renamed from tab" })
    await renamed.click({ button: "right" })
    await page.getByRole("menuitem", { name: "Close tab", exact: true }).click()
    await expect(renamed).toBeHidden()
    await page.getByRole("button", { name: "Home", exact: true }).click()
    await expect(
      page.locator('[data-component="home-session-row"]').filter({ hasText: "Renamed from tab" }),
    ).toBeVisible()
  })

  test("renames an inactive tab without switching sessions", async ({ page }) => {
    await page.getByRole("button", { name: "Home", exact: true }).click()
    await page.locator('[data-component="home-session-row"]').filter({ hasText: fixture.expected.sourceTitle }).click()
    await expect(heading(page, fixture.expected.sourceTitle)).toBeVisible()
    await tabs(page).filter({ hasText: fixture.expected.targetTitle }).click({ button: "right" })
    await page.getByRole("menuitem", { name: "Rename", exact: true }).click()
    const input = page.locator('[data-slot="tab-title"][contenteditable="plaintext-only"]')
    await expect(input).toBeFocused()
    await input.fill("Inactive tab renamed")
    await input.press("Tab")
    await expect(heading(page, fixture.expected.sourceTitle)).toBeVisible()
    await expect(page).toHaveURL(new RegExp(`/session/${fixture.sourceID}$`))
    await tabs(page).filter({ hasText: "Inactive tab renamed" }).click()
    await expect(heading(page, "Inactive tab renamed")).toBeVisible()
    expect(renames).toEqual([{ sessionID: fixture.targetID, body: { title: "Inactive tab renamed" } }])
    await page.reload()
    await expect(heading(page, "Inactive tab renamed")).toBeVisible()
  })
})

test.describe("revert", () => {
  const messages = [
    { id: "msg_first", type: "user", text: "First prompt", time: { created: 1 } },
    {
      id: "msg_first_reply",
      type: "assistant",
      agent: "build",
      model: { id: "test", providerID: "opencode" },
      content: [{ type: "text", text: "First reply" }],
      time: { created: 2, completed: 3 },
    },
    { id: "msg_second", type: "user", text: "Second prompt", time: { created: 4 } },
  ] satisfies SessionMessageInfo[]

  const workspace = {
    name: "SessionMessageRevert",
    pageMessages: () => ({ items: messages }),
  }

  test("footer edit leaves the draft alone and rewinds only on send", async ({ page }) => {
    const steps: string[] = []
    await openSession(page, {
      ...workspace,
      onRevertStage: ({ messageID }) => steps.push(messageID),
      onPrompt: ({ body }) => steps.push(String(body.text)),
    })
    const prompt = page.getByRole("textbox", { name: "Prompt" })
    await prompt.fill("My draft")
    const message = page.locator('[data-message-id="msg_first"]')
    const editor = message.getByRole("textbox", { name: "Edit" })
    await chooseUserMessageAction(page, message, "Edit")
    await expect(editor).toHaveValue("First prompt")
    await message.getByRole("button", { name: "Cancel" }).click()
    await expect(editor).toBeHidden()
    await expect(prompt).toHaveText("My draft")
    expect(steps).toEqual([])
    await chooseUserMessageAction(page, message, "Edit")
    await editor.fill("Changed question")
    await editor.press("Shift+Enter")
    await editor.pressSequentially("Second line")
    await expect(editor).toHaveValue("Changed question\nSecond line")
    await editor.press("Enter")
    await expect(editor).toBeHidden()
    expect(steps).toEqual(["msg_first", "Changed question\nSecond line"])
    await expect(prompt).toHaveText("My draft")
  })

  test("footer edit follows the composer selection until send", async ({ page }) => {
    const sessionID = "ses_edit_selection"
    const received: unknown[] = []
    const original = { agent: "build", model: { providerID: "opencode", modelID: "alpha", variant: "low" } }
    await openSession(page, {
      ...workspace,
      sessions: [{ id: sessionID, agent: "build", model: { providerID: "opencode", id: "alpha", variant: "low" } }],
      agents: ["build", "plan"].map((id) => ({
        id,
        name: id === "build" ? "Build" : "Plan",
        mode: "primary",
        hidden: false,
        request: { settings: {}, headers: {}, body: {} },
        permissions: [],
      })),
      provider: provider(
        { id: "alpha", name: "Alpha", variants: { low: {} } },
        { id: "beta", name: "Beta", variants: { high: {} } },
      ),
      pageMessages: () => ({ items: [{ ...messages[0]!, metadata: original }, ...messages.slice(1)] }),
      onPrompt: ({ body }) => received.push(body.metadata),
    })
    const message = page.locator('[data-timeline-row="UserMessage"][data-message-id="msg_first"]')
    await chooseUserMessageAction(page, message, "Edit")
    await expect(message).toContainText("Alpha")
    const composer = page.locator('[data-component="composer"]')
    await composer.locator('[data-action="composer-agent"]').click()
    await composer.locator('[data-action="composer-model"]').click()
    await page.getByRole("dialog", { name: "Select model" }).getByRole("button", { name: /^Beta/ }).click()
    await composer.hover()
    await composer.getByRole("button", { name: "Choose model variant" }).click()
    await page.getByRole("menuitemradio", { name: "high", exact: true }).click()
    await expect(message).toContainText(/plan.*Beta.*high/i)
    page.on("request", (request) => {
      if (request.method() !== "POST") return
      const path = new URL(request.url()).pathname
      if (path === `/api/session/${sessionID}/revert/commit`) received.push("commit")
      if (path === `/api/session/${sessionID}/agent` || path === `/api/session/${sessionID}/model`)
        received.push(request.postDataJSON())
    })
    const editor = message.getByRole("textbox", { name: "Edit" })
    await editor.fill("Use current selection")
    await editor.press("Enter")
    await expect(editor).toBeHidden()
    expect(received).toEqual([
      { agent: "plan" },
      "commit",
      { model: { id: "beta", providerID: "opencode", variant: "high" } },
      expect.objectContaining({ agent: "plan", model: { modelID: "beta", providerID: "opencode", variant: "high" } }),
    ])
  })

  test("footer fork keeps the reply and opens a blank prompt", async ({ page }) => {
    const boundaries: string[] = []
    const { session } = await openSession(page, {
      ...workspace,
      onFork: ({ body }) => void boundaries.push(String(body.before)),
    })
    await page.getByRole("textbox", { name: "Prompt" }).fill("Original draft")
    const footer = page.locator('[data-slot="text-part-copy-wrapper"]')
    await footer.getByRole("button", { name: "More actions" }).click()
    await page.getByRole("menuitem", { name: "Create new session" }).click()
    await expect(page).toHaveURL(sessionHref(session.id + "_fork"))
    await expect(page.getByRole("textbox", { name: "Prompt" })).toHaveText("")
    expect(boundaries).toEqual(["msg_second"])
  })

  test("reverts directly to the selected user message", async ({ page }) => {
    const staged: { sessionID: string; messageID: string }[] = []
    const { session } = await openSession(page, { ...workspace, onRevertStage: (input) => staged.push(input) })
    const settles: string[] = []
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname
      const step = ["/interrupt", "/wait", "/revert/stage"].find((suffix) => path.endsWith(`/${session.id}${suffix}`))

      if (step) settles.push(step)
    })
    const message = page.locator('[data-message-id="msg_second"]')

    const response = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === `/api/session/${session.id}/revert/stage`,
    )

    // The newest prompt's revert undoes the last turn.
    await chooseUserMessageAction(page, message, "Undo")
    expect((await response).ok()).toBe(true)

    await expect(page.getByRole("textbox", { name: "Prompt" })).toHaveText("Second prompt")
    expect(staged).toEqual([{ sessionID: session.id, messageID: "msg_second" }])
    // Interrupt acknowledges before the run settles, and the server refuses to stage while it is active.
    expect(settles).toEqual(["/interrupt", "/wait", "/revert/stage"])
  })

  test("Undo on the Reverted toast clears the revert and puts the draft back before the staged event arrives", async ({
    page,
  }) => {
    const { session, editor } = await openSession(page, workspace)
    const prompt = page.getByRole("textbox", { name: "Prompt" })
    await editor.pressSequentially("Unsent draft")
    const message = page.locator('[data-message-id="msg_second"]')
    await chooseUserMessageAction(page, message, "Undo")
    await expect(prompt).toHaveText("Second prompt")

    const cleared = page.waitForRequest(
      (request) =>
        request.method() === "DELETE" && new URL(request.url()).pathname === `/api/session/${session.id}/revert`,
    )

    // The mock server never sends session.revert.staged, so Undo must not depend on it.
    await page.locator('[data-testid^="toast-v2-"]').getByRole("button", { name: "Undo", exact: true }).click()
    await cleared
    await expect(prompt).toHaveText("Unsent draft")
  })

  test("a second /undo before the staged event rewinds one prompt further, and /redo retires the toast", async ({
    page,
  }) => {
    const staged: { sessionID: string; messageID: string }[] = []
    const { session, editor } = await openSession(page, { ...workspace, onRevertStage: (input) => staged.push(input) })
    const prompt = page.getByRole("textbox", { name: "Prompt" })

    const undoToast = page.locator('[data-testid^="toast-v2-"]').getByRole("button", { name: "Undo", exact: true })

    const slash = async (command: string) => {
      await editor.press("ControlOrMeta+a")
      await editor.press("Backspace")
      await editor.pressSequentially(`/${command}`)
      await expect(
        page.locator('[data-component="composer-suggestions"] [data-suggestion-id][data-active]'),
      ).toContainText(`/${command}`)
      await editor.press("Enter")
    }

    // The mock server never sends session.revert.staged, so each step must build on the last request's result.
    await slash("undo")
    await expect(prompt).toHaveText("Second prompt")
    await expect(undoToast).toBeVisible()
    await slash("undo")
    await expect(prompt).toHaveText("First prompt")
    expect(staged).toEqual([
      { sessionID: session.id, messageID: "msg_second" },
      { sessionID: session.id, messageID: "msg_first" },
    ])

    const cleared = page.waitForResponse(
      (response) =>
        response.request().method() === "DELETE" &&
        new URL(response.url()).pathname === `/api/session/${session.id}/revert`,
    )

    await slash("redo")
    expect((await cleared).ok()).toBe(true)
    await expect(undoToast).toHaveCount(0)
  })

  test("Undo after switching tabs restages the earlier revert in the Session it came from", async ({ page }) => {
    const staged: { sessionID: string; messageID: string }[] = []
    const cleared: string[] = []

    const { editor } = await openSession(page, {
      ...workspace,
      sessions: [
        { id: "ses_rewind_a", title: "Rewind source", revert: { messageID: "msg_second" } },
        { id: "ses_rewind_b", title: "Rewind other" },
      ],
      onRevertStage: (input) => staged.push(input),
    })

    page.on("request", (request) => {
      if (request.method() === "DELETE") cleared.push(new URL(request.url()).pathname)
    })
    const prompt = page.getByRole("textbox", { name: "Prompt" })
    await editor.pressSequentially("Draft in source")
    // The session is already reverted to msg_second, so msg_first is the newest prompt left.
    const message = page.locator('[data-timeline-row="UserMessage"][data-message-id="msg_first"]')
    await chooseUserMessageAction(page, message, "Undo")
    await expect(prompt).toHaveText("First prompt")

    await tabs(page).filter({ hasText: "Rewind other" }).click()
    await expectSessionTitle(page, "Rewind other")

    const restaged = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/api/session/ses_rewind_a/revert/stage",
    )

    await page.locator('[data-testid^="toast-v2-"]').getByRole("button", { name: "Undo", exact: true }).click()
    await restaged
    expect(staged).toEqual([
      { sessionID: "ses_rewind_a", messageID: "msg_first" },
      { sessionID: "ses_rewind_a", messageID: "msg_second" },
    ])
    expect(cleared).toEqual([])

    await tabs(page).filter({ hasText: "Rewind source" }).click()
    await expectSessionTitle(page, "Rewind source")
    await expect(prompt).toHaveText("Draft in source")
  })

  test("redo restores every reverted message at once, as in the TUI", async ({ page }) => {
    const staged: { sessionID: string; messageID: string }[] = []

    const { editor } = await openSession(page, {
      ...workspace,
      sessions: [{ id: "ses_revert_redo", title: "Session message revert", revert: { messageID: "msg_first" } }],
      onRevertStage: (input) => staged.push(input),
    })

    const cleared = page.waitForResponse(
      (response) =>
        response.request().method() === "DELETE" &&
        new URL(response.url()).pathname === "/api/session/ses_revert_redo/revert",
    )

    await editor.pressSequentially("/redo")
    await expect(
      page.locator('[data-component="composer-suggestions"] [data-suggestion-id][data-active]'),
    ).toContainText("/redo")
    await editor.press("Enter")

    expect((await cleared).ok()).toBe(true)
    expect(staged).toEqual([])
  })

  test("hides revert actions in a child session", async ({ page }) => {
    await mockWorkspace(page, {
      ...workspace,
      sessions: [
        { id: "ses_parent", title: "Parent session" },
        { id: "ses_child", title: "Session message revert", parentID: "ses_parent" },
      ],
    })
    await page.goto(sessionHref("ses_child"))
    await expectSessionTitle(page, "Session message revert")
    const row = page.locator('[data-message-id="msg_second"]')
    const footer = row.locator('[data-slot="user-message-footer"]')
    await row.locator('[data-slot="user-message-text"]').hover()
    await expect(footer).toHaveCSS("opacity", "1")
    await expect(footer.getByRole("button", { name: "Copy message", exact: true })).toBeVisible()
    await expect(footer.getByRole("button", { name: /^(Revert to here|Undo)$/ })).toHaveCount(0)
    await expect(footer.getByRole("button", { name: "Fork from here", exact: true })).toHaveCount(0)
    // A child session offers neither fork nor revert, so the trailing actions menu is absent too.
    await expect(footer.getByRole("button", { name: "More actions", exact: true })).toHaveCount(0)
    // The child session's bottom bar already names the agent and model, so the message footer omits its agent icon.
    await expect(page.locator('[data-component="subagent-bar"]')).toBeVisible()
    await expect(footer.locator('[data-slot="user-message-agent"]')).toHaveCount(0)

    const reply = page.locator('[data-component="text-part"]', { hasText: "First reply" })
    const agent = reply.locator('[data-slot="text-part-agent"]')
    await agent.hover()
    const details = page.getByRole("tooltip")
    await expect(details).toHaveCount(1)
    await expect(details).not.toContainText(/build/i)
    await expect(details).not.toContainText(/test/i)
  })
})

test("a running session has no Delete in its header menu", async ({ page }) => {
  const running = { id: "ses_header_running", title: "Running header session" }
  await mockWorkspace(page, {
    name: "HeaderRunning",
    sessions: [running],
    sessionStatus: { [running.id]: { type: "running" } },
  })
  await page.goto(sessionHref(running.id))
  await expectSessionTitle(page, running.title)

  const header = page.locator("[data-session-title]")
  await header.getByRole("button", { name: "More options", exact: true }).click()
  await expect(page.getByRole("menuitem", { name: "Rename", exact: true })).toBeVisible()
  expect(await page.getByRole("menuitem", { name: "Delete…", exact: true }).count()).toBe(0)
})

test("a session waiting on a permission has no Delete in its header menu", async ({ page }) => {
  const id = "ses_header_permission"
  await mockWorkspace(page, {
    name: "HeaderPermission",
    sessions: [{ id, title: "Permission header session" }],
    sessionPermissions: {
      [id]: [
        {
          id: "permission-header",
          sessionID: id,
          permission: "shell",
          patterns: ["git status"],
          metadata: {},
          always: [],
        },
      ],
    },
  })
  await page.goto(sessionHref(id))
  await expectSessionTitle(page, "Permission header session")
  await expect(page.locator('[data-component="dock-prompt"][data-kind="permission"]')).toBeVisible()

  const header = page.locator("[data-session-title]")
  await header.getByRole("button", { name: "More options", exact: true }).click()
  await expect(page.getByRole("menuitem", { name: "Rename", exact: true })).toBeVisible()
  expect(await page.getByRole("menuitem", { name: "Delete…", exact: true }).count()).toBe(0)
})

test("a session waiting on a form has no Delete in its header menu", async ({ page }) => {
  const id = "ses_header_form"
  await mockWorkspace(page, {
    name: "HeaderForm",
    sessions: [{ id, title: "Form header session" }],
    forms: [
      {
        id: "form-header",
        sessionID: id,
        title: "Questions",
        metadata: { kind: "question" },
        fields: [
          {
            key: "q0",
            type: "string",
            title: "Implementation",
            description: "Which implementation should be used?",
            options: [{ value: "minimal", label: "Minimal" }],
            custom: true,
          },
        ],
      },
    ],
  })
  await page.goto(sessionHref(id))
  await expectSessionTitle(page, "Form header session")
  await expect(page.locator('[data-component="dock-prompt"][data-kind="question"]')).toBeVisible()

  const header = page.locator("[data-session-title]")
  await header.getByRole("button", { name: "More options", exact: true }).click()
  await expect(page.getByRole("menuitem", { name: "Rename", exact: true })).toBeVisible()
  expect(await page.getByRole("menuitem", { name: "Delete…", exact: true }).count()).toBe(0)
})

test("an idle root with a running child has no Delete in its header menu", async ({ page }) => {
  const parent = { id: "ses_header_parent", title: "Parent header session" }
  const child = { id: "ses_header_child", title: "Running child session", parentID: parent.id }
  await mockWorkspace(page, {
    name: "HeaderChild",
    sessions: [parent, child],
    sessionStatus: { [child.id]: { type: "running" } },
  })
  await page.goto(sessionHref(parent.id))
  await expectSessionTitle(page, parent.title)

  const header = page.locator("[data-session-title]")
  await header.getByRole("button", { name: "More options", exact: true }).click()
  await expect(page.getByRole("menuitem", { name: "Rename", exact: true })).toBeVisible()
  expect(await page.getByRole("menuitem", { name: "Delete…", exact: true }).count()).toBe(0)
})
