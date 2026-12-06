import { expect, story } from "../../stories/playwright/story"

/** The first text row's time and lines, measured in the browser. */
function measure(part: Element) {
  const body = part.querySelector('[data-slot="text-part-body"]')!
  const paragraph = body.querySelector("p")!
  // SAFETY: the row's own markup always renders the time element these tests measure.
  const time = part.querySelector('[data-slot="part-time"]') as HTMLElement
  // SAFETY: the time renders inside the tooltip trigger that carries the float and alignment.
  const trigger = time.closest('[data-component="tooltip-v2-trigger"]') as HTMLElement
  const range = document.createRange()
  range.selectNodeContents(paragraph)
  const rects = [...range.getClientRects()].filter((rect) => rect.height > 0 && rect.width > 0)
  const timeRect = time.getBoundingClientRect()
  const triggerRect = trigger.getBoundingClientRect()
  const style = getComputedStyle(trigger)

  return {
    float: style.float,
    bodyLeft: body.getBoundingClientRect().left,
    time: {
      left: timeRect.left,
      right: timeRect.right,
      top: timeRect.top,
      bottom: timeRect.bottom,
      height: timeRect.height,
    },
    trigger: { bottom: triggerRect.bottom },
    lines: rects.map((rect) => ({
      left: rect.left,
      top: rect.top,
      bottom: rect.bottom,
      center: rect.top + rect.height / 2,
    })),
  }
}

story("shows a start time on each assistant row", async ({ mount, page }) => {
  await mount("current-session-timeline-rows--response-speed")

  const times = page.locator('[data-slot="part-time"]')
  await expect(times.first()).toBeVisible()

  const parts = page.locator('[data-component="text-part"]')
  const rows = await page.locator("[data-timeline-row]").count()
  expect(await times.count()).toBeGreaterThan(0)
  expect(await times.count()).toBeLessThanOrEqual(await parts.count() + rows)

  // A same-day label is a clock, never the turn footer's text.
  expect(await times.first().innerText()).toMatch(/^\d{2}:\d{2}$|^\w{3} \d{1,2} \d{2}:\d{2}$/)

  // Hovering opens the same tooltip the footer uses; the element is not a tab stop.
  await times.first().hover()
  const tip = page.getByRole("tooltip").filter({ hasText: /\d{4}/ })
  await expect(tip).toBeVisible()
  await expect(times.first()).not.toHaveAttribute("tabindex", /.+/)
})

story("indents only the first line and centers the time on it", async ({ mount, page }) => {
  await page.setViewportSize({ width: 420, height: 800 })
  await mount("current-session-part-time--current-prose")

  const part = page.locator('[data-component="text-part"]').first()
  await expect(part.locator('[data-slot="part-time"]')).toBeVisible()

  const geometry = await part.evaluate(measure)

  expect(geometry.float).toBe("inline-start")
  expect(geometry.lines.length).toBeGreaterThan(1)
  // The first line starts after the time; the time sits on its bottom edge rather than floating above it.
  expect(geometry.time.right).toBeLessThanOrEqual(geometry.lines[0]!.left)
  expect(geometry.time.bottom).toBeGreaterThan(geometry.lines[0]!.center)
  expect(Math.abs(geometry.time.bottom - geometry.lines[0]!.bottom)).toBeLessThan(4)
  // Its one-line box ends before the second line, so the float never pushes it in.
  expect(geometry.trigger.bottom).toBeLessThanOrEqual(geometry.lines[1]!.top + 0.5)
  // Wrapped lines return to the body's left edge.
  expect(Math.abs(geometry.lines[1]!.left - geometry.bodyLeft)).toBeLessThan(1.5)
})

story("keeps the original layout when a label is omitted", async ({ mount, page }) => {
  await mount("current-session-part-time--current")

  for (const id of ["msg_part_time_assistant:text:1", "msg_part_time_assistant:text:3"]) {
    const part = page.locator(`[data-timeline-part-id="${id}"]`)
    await expect(part).toBeVisible()
    await expect(part.locator('[data-slot="part-time"]')).toHaveCount(0)

    const geometry = await part.evaluate((element) => {
      const body = element.querySelector('[data-slot="text-part-body"]')!
      const paragraph = body.querySelector("p")!

      return {
        firstChildIsBody: element.firstElementChild === body,
        bodyLeft: body.getBoundingClientRect().left,
        textLeft: paragraph.getBoundingClientRect().left,
        bodyTop: body.getBoundingClientRect().top,
        partTop: element.getBoundingClientRect().top,
      }
    })

    // No element and no indent: the reply starts where it did before timestamps existed.
    expect(geometry.firstChildIsBody).toBe(true)
    expect(Math.abs(geometry.textLeft - geometry.bodyLeft)).toBeLessThan(1)
    expect(Math.abs(geometry.bodyTop - geometry.partTop)).toBeLessThan(1)
  }

  // A code-first reply without a label keeps its content on the row's first line, with no blank line above.
  const code = page.locator('[data-timeline-part-id="msg_part_time_assistant:text:4"]')
  await expect(code.locator("pre")).toBeVisible()

  const geometry = await code.evaluate((element) => {
    const body = element.querySelector('[data-slot="text-part-body"]')!

    return {
      firstChildIsBody: element.firstElementChild === body,
      hasTime: element.querySelector('[data-slot="part-time"]') !== null,
    }
  })

  expect(geometry.firstChildIsBody).toBe(true)
  expect(geometry.hasTime).toBe(false)
})

story("puts the time above a first code block without narrowing it", async ({ mount, page }) => {
  await mount("current-session-part-time--current")

  const part = page.locator('[data-timeline-part-id="msg_part_time_assistant:text:2"]')
  const time = part.locator('[data-slot="part-time"]')
  await expect(time).toBeVisible()
  await expect(part.locator("pre")).toBeVisible()

  const geometry = await part.evaluate((element) => {
    const body = element.querySelector('[data-slot="text-part-body"]')!
    const markdown = body.querySelector('[data-component="markdown"]')!
    const pre = body.querySelector("pre")!
    // SAFETY: this row always renders the time element being measured.
    const timeElement = element.querySelector('[data-slot="part-time"]') as HTMLElement
    // SAFETY: the time renders inside the tooltip trigger that carries the float and centering.
    const trigger = timeElement.closest('[data-component="tooltip-v2-trigger"]') as HTMLElement
    const style = getComputedStyle(trigger)

    return {
      float: style.float,
      triggerWidth: trigger.getBoundingClientRect().width,
      bodyWidth: body.getBoundingClientRect().width,
      timeBottom: timeElement.getBoundingClientRect().bottom,
      preTop: pre.getBoundingClientRect().top,
      preWidth: pre.getBoundingClientRect().width,
      markdownWidth: markdown.getBoundingClientRect().width,
    }
  })

  // A non-prose first block gets the label on its own line above, not a float that would narrow or cover it.
  expect(geometry.float).toBe("none")
  // It still only takes the label's width: a box spanning the row would sit on the content's left edge.
  expect(geometry.triggerWidth).toBeLessThan(geometry.bodyWidth / 4)
  expect(geometry.timeBottom).toBeLessThanOrEqual(geometry.preTop + 0.5)
  expect(Math.abs(geometry.preWidth - geometry.markdownWidth)).toBeLessThan(1)
})

story("times a failed tool row and an unknown tool row", async ({ mount, page }) => {
  await mount("current-session-part-time--current-everything")

  for (const id of ["tool_part_time_failed", "tool_part_time_custom"]) {
    const row = page.locator(`[data-timeline-part-id="${id}"]`)
    await expect(row).toBeVisible()
    await expect(row.locator('[data-slot="part-time"]')).toHaveCount(1)
  }
})

story("draws one time per visible row and none inside an opened group", async ({ mount, page }) => {
  await mount("next-session-part-time--detailed")

  const next = page.locator('[data-timeline="next"]')
  await expect(next.first()).toBeVisible()
  const times = next.locator('[data-slot="part-time"]')
  await expect(times.first()).toBeVisible()

  const count = await times.count()
  expect(count).toBeGreaterThan(5)

  const trigger = next
    .locator('[data-component="collapsed-tool-group"]')
    .filter({ has: page.locator('[data-slot="part-time"]') })
    .first()
    .locator(':scope > [data-component="collapsible"] > [data-slot="collapsible-trigger"]')

  await expect(trigger.locator('[data-slot="part-time"]')).toHaveCount(1)
  await trigger.click()
  await expect(trigger).toHaveAttribute("aria-expanded", "true")
  // Opening the row shows its items without adding a second time or changing any other row's label.
  await expect(times).toHaveCount(count)
})

story("gives every thought row of a thoughts-only group its own time", async ({ mount, page }) => {
  await mount("next-session-part-time--detailed")

  const thoughts = page.locator('[data-timeline="next"] [data-component="reasoning-part"]')
  await expect(thoughts).toHaveCount(2)

  const labels: string[] = []

  for (const thought of await thoughts.all()) {
    await expect(thought.locator('[data-slot="part-time"]')).toHaveCount(1)
    labels.push(await thought.locator('[data-slot="part-time"]').innerText())
  }

  expect(labels[0]).toMatch(/^\d{2}:\d{2}$/)
  expect(labels[1]).toMatch(/^\d{2}:\d{2}$/)
  expect(labels[0]).not.toBe(labels[1])
})

story("puts one time in the first file of a file group in both timelines", async ({ mount, page }) => {
  for (const storyID of ["current-session-part-time--current-file-group", "next-session-part-time--detailed"]) {
    await mount(storyID)

    const groups = page.locator('[data-component="apply-patch-tool"]')
    let found = false

    for (const group of await groups.all()) {
      const files = group.locator('[data-slot="apply-patch-file-info"]')

      if ((await files.count()) !== 2) continue

      found = true

      // Only the first file leads the row; the second file gets no second time.
      await expect(files.nth(0).locator('[data-slot="part-time"]')).toHaveCount(1)
      await expect(files.nth(1).locator('[data-slot="part-time"]')).toHaveCount(0)
    }

    expect(found).toBe(true)
  }
})

story("keeps a narrow row inside its trigger", async ({ mount, page }) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await mount("current-session-part-time--current")

  const trigger = page
    .locator('[data-component="collapsed-tool-group"]')
    .filter({ has: page.locator('[data-slot="part-time"]') })
    .first()
    .locator(':scope > [data-component="collapsible"] > [data-slot="collapsible-trigger"]')

  const geometry = await trigger.evaluate((element) => {
    const content = element.querySelector('[data-slot="basic-tool-tool-trigger-content"]')!

    return {
      triggerRight: element.getBoundingClientRect().right,
      contentRight: content.getBoundingClientRect().right,
      contentClientWidth: content.clientWidth,
      contentScrollWidth: content.scrollWidth,
    }
  })

  expect(geometry.contentRight).toBeLessThanOrEqual(geometry.triggerRight + 1)
  expect(geometry.contentScrollWidth).toBeLessThanOrEqual(geometry.contentClientWidth + 1)
})
