import type { Locator, Page } from "@playwright/test"
import { expect, sourceURL, story } from "../../stories/playwright/story"

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a4ioAAAAASUVORK5CYII=",
  "base64",
)

const fixture = sourceURL(new URL("./markdown.fixture.tsx", import.meta.url))

story.beforeEach(async ({ mount }) => {
  const root = await mount("components-markdown--complete-response")
  await expect(root.locator('[data-component="markdown"]')).toHaveAttribute("data-markdown-ready", "")
})

story("renders small completed Markdown immediately without skipping sanitization", async ({ page }) => {
  const result = await page.evaluate(async (fixture) => {
    const { mountMarkdown } = await import(fixture)
    await mountMarkdown({
      text: '**Small response**\n\n<img src="missing" onerror="alert(1)"><script>alert(2)</script>',
    })
    const markdown = document.querySelector('[data-testid="markdown-fixture"] [data-component="markdown"]')!

    return {
      ready: markdown.hasAttribute("data-markdown-ready"),
      bold: markdown.querySelector("strong")?.textContent,
      unsafe: markdown.querySelectorAll("script, [onerror]").length,
    }
  }, fixture)

  expect(result).toEqual({ ready: true, bold: "Small response", unsafe: 0 })
  const harness = page.getByTestId("markdown-fixture")
  await harness.getByLabel("Markdown text").fill("```ts\nconst value = 42\n```")
  await expect(harness.locator('[data-component="markdown"]')).toHaveAttribute("data-markdown-ready", "")
  await expect(harness.locator("pre code")).toHaveText("const value = 42")
  await expect(harness.locator("pre.highlights")).toBeVisible()
})

story("uses shared hover hints for hidden link destinations and session IDs", async ({ page }) => {
  const url = "https://example.com/docs"
  const site = "https://example.com"
  const id = "ses_0123456789abcdefghijklmnop"
  await page.evaluate(
    async ({ fixture, url, site, id }) => {
      const { mountMarkdown } = await import(fixture)
      const homepage = `[${site}](${site}/)`
      await mountMarkdown({
        text: `[Read **the docs**](${url} "Documentation") · <${url}> · ${homepage} · ${id}`,
        sessionTitles: { [id]: "Release notes" },
        userText: `${homepage} · Check @session:${id}`,
      })
    },
    { fixture, url, site, id },
  )

  const harness = page.getByTestId("markdown-fixture")
  const markdown = harness.locator('[data-component="markdown"]')
  const labeled = markdown.getByRole("link", { name: "Read the docs" })
  const literal = markdown.getByRole("link", { name: url, exact: true })
  const reference = markdown.getByRole("button", { name: "@Release notes" })
  const tooltip = page.getByRole("tooltip")
  await expect(reference).toBeVisible()
  await page.clock.install()

  await labeled.getByText("the docs").hover()
  await page.clock.runFor(650)
  await expect(tooltip).toHaveText(url)
  await expect(tooltip).toHaveAttribute("data-component", "tooltip-v2")
  await expect(labeled).toHaveAccessibleDescription(url)
  await expect(labeled).not.toHaveAttribute("title", /.+/)

  await literal.hover()
  await page.clock.runFor(650)
  await expect(tooltip).toHaveCount(0)

  const userMessage = harness.locator('[data-component="user-message"]')
  for (const message of [markdown, userMessage]) {
    const homepage = message.getByRole("link", { name: site, exact: true })
    await expect(homepage).toHaveAttribute("href", site + "/")
    await homepage.hover()
    await page.clock.runFor(650)
    await expect(tooltip).toHaveCount(0)
  }

  await reference.hover()
  await page.clock.runFor(650)
  await expect(tooltip).toHaveText(id)
  await expect(reference).not.toHaveAttribute("title", /.+/)

  await page.keyboard.press("Escape")
  await expect(tooltip).toHaveCount(0)

  const userReference = userMessage.getByRole("button", { name: "@Release notes" })
  await userReference.hover()
  await page.clock.runFor(650)
  await expect(tooltip).toHaveText(id)
  await expect(userReference).not.toHaveAttribute("title", /.+/)
})

story("formats sent user code and named links while keeping whole-message copy verbatim", async ({ page }) => {
  const id = "ses_0123456789abcdefghijklmnop"
  const url = "https://example.com/docs"
  const code = [
    `const sample = "${url} @session:${id}"`,
    ...Array.from({ length: 12 }, (_, index) => `  // source line ${index}`),
    `const long = "${"x".repeat(120)}"`,
  ].join("\n")
  const userText = [`Run \`bun test\` and open [the docs](${url}).`, "```ts", code, "```", "That is all."].join("\n")
  await page.setViewportSize({ width: 390, height: 800 })
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"])
  await page.evaluate(
    async ({ fixture, id, userText }) => {
      const { mountMarkdown } = await import(fixture)
      await mountMarkdown({
        text: "Fixture mounted",
        userText,
        foldUserText: true,
        sessionTitles: { [id]: "Release notes" },
      })
    },
    { fixture, id, userText },
  )

  const message = page.getByTestId("markdown-fixture").locator('[data-component="user-message"]')
  const bubble = message.locator('[data-slot="user-message-text"]')
  await expect(bubble.locator('[data-slot="user-message-code-block"]')).toHaveCount(1)
  expect(await bubble.locator('[data-component="markdown"]:not([data-markdown-ready])').count()).toBe(0)
  await expect(bubble.locator("code").filter({ hasText: "bun test" })).toHaveText("bun test")
  const link = bubble.getByRole("link", { name: "the docs" })
  await expect(link).toHaveAttribute("href", url)
  await link.hover()
  await expect(link).toHaveAccessibleDescription(url)

  const more = message.getByRole("button", { name: "Read more" })
  await expect(more).toHaveAttribute("aria-expanded", "false")
  await more.click()
  await expect(message.getByRole("button", { name: "Show less" })).toHaveAttribute("aria-expanded", "true")
  const tail = bubble.getByText("That is all.")
  await tail.scrollIntoViewIfNeeded()
  await expect(tail).toBeInViewport()

  const pre = bubble.locator("pre")
  const block = bubble.locator('[data-component="markdown-code"]')
  expect(await block.evaluate((node) => getComputedStyle(node, "::before").content)).toBe('"ts"')
  expect(await block.evaluate((node) => getComputedStyle(node, "::after").maskImage)).toContain("data:image/svg+xml")
  await expect(pre).toHaveCSS("font-size", "11px")
  await expect(pre).toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
  const copyBox = (await block.getByRole("button", { name: "Copy", exact: true }).boundingBox())!
  expect(copyBox.y + copyBox.height).toBeLessThanOrEqual((await pre.boundingBox())!.y)
  await expect
    .poll(() =>
      pre
        .locator("code span[style]")
        .evaluateAll((spans) => new Set(spans.map((node) => getComputedStyle(node).color)).size),
    )
    .toBeGreaterThan(1)
  expect(await pre.locator("code").textContent()).toBe(code)
  await expect(pre.getByRole("link")).toHaveCount(0)
  await expect(pre.getByRole("button")).toHaveCount(0)
  expect(await pre.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true)
  expect(await bubble.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)

  // Chromium uses the platform line endings when it hands text to the native clipboard.
  const copiedText = () => page.evaluate(async () => (await navigator.clipboard.readText()).replaceAll("\r\n", "\n"))
  await pre.locator("..").getByRole("button", { name: "Copy", exact: true }).click()
  await expect.poll(copiedText).toBe(code)
  await message.getByRole("button", { name: "Copy message", exact: true }).click()
  await expect.poll(copiedText).toBe(userText)
})

story("renders nested sent lists and quotes inside a narrow, foldable user bubble", async ({ page }) => {
  const id = "ses_0123456789abcdefghijklmnop"
  const url = "https://example.com/checklist"
  const userText = [
    "3. Read [the checklist](" + url + ").",
    "   - Run `bun test` for @session:" + id + ".",
    "4. Review the result.",
    "",
    "> Quoted instructions",
    ">",
    "> ```",
    ">   @session:" + id,
    "> ```",
    ">",
    ...Array.from({ length: 12 }, (_, index) => "> Note " + (index + 1)),
    "",
    "After the quote.",
  ].join("\n")

  await page.setViewportSize({ width: 390, height: 800 })
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"])
  await page.evaluate(
    async ({ fixture, id, userText }) => {
      const { mountMarkdown } = await import(fixture)
      await mountMarkdown({
        text: "Fixture mounted",
        userText,
        foldUserText: true,
        sessionTitles: { [id]: "Release notes" },
      })
    },
    { fixture, id, userText },
  )

  const message = page.getByTestId("markdown-fixture").locator('[data-component="user-message"]')
  const bubble = message.locator('[data-slot="user-message-text"]')
  const ordered = bubble.locator("ol")
  await expect(ordered).toHaveAttribute("start", "3")
  await expect(ordered).toHaveCSS("list-style-type", "decimal")
  await expect(ordered.locator(":scope > li")).toHaveCount(2)
  const nested = ordered.locator("li > ul")
  await expect(nested).toHaveCSS("list-style-type", "circle")
  await expect(nested.locator("code")).toHaveText("bun test")
  await expect(nested.getByRole("button", { name: "@Release notes" })).toBeVisible()

  const link = ordered.getByRole("link", { name: "the checklist" })
  await link.hover()
  await expect(link).toHaveAccessibleDescription(url)

  const more = message.getByRole("button", { name: "Read more" })
  await expect(more).toHaveAttribute("aria-expanded", "false")
  await more.click()
  await expect(message.getByRole("button", { name: "Show less" })).toHaveAttribute("aria-expanded", "true")
  const tail = bubble.getByText("After the quote.")
  await tail.scrollIntoViewIfNeeded()
  await expect(tail).toBeInViewport()

  const quote = bubble.locator("blockquote")
  await expect(quote).toHaveCSS("border-inline-start-width", "2px")
  await expect(quote.getByText("Quoted instructions")).toBeVisible()
  await expect(quote.locator("pre code")).toHaveText("@session:" + id)
  await expect(quote.getByRole("button", { name: "@Release notes" })).toHaveCount(0)
  expect(await bubble.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)

  await message.getByRole("button", { name: "Copy message", exact: true }).click()
  await expect
    .poll(() => page.evaluate(async () => (await navigator.clipboard.readText()).replaceAll("\r\n", "\n")))
    .toBe(userText)
})

story("scrolls chat code after 20 lines and copies the entire block", async ({ page }) => {
  const lines = Array.from({ length: 21 }, (_, index) => `line ${index + 1}`)
  const fence = (count: number) => ["```text", ...lines.slice(0, count), "```"].join("\n")
  const text = [fence(20), fence(21)].join("\n\n")
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"])
  await page.evaluate(async ({ fixture, text }) => {
    const { mountMarkdown } = await import(fixture)
    await mountMarkdown({ text, userText: text, assistantReply: true })
  }, { fixture, text })

  const harness = page.getByTestId("markdown-fixture")
  for (const slot of ["user-message-text", "text-part-body"]) {
    const blocks = harness.locator(`[data-slot="${slot}"] [data-component="markdown-code"]`)
    await expect(blocks).toHaveCount(2)
    const short = blocks.first().locator("pre")
    const long = blocks.last().locator("pre")
    expect(await short.evaluate((node) => node.scrollHeight - node.clientHeight)).toBe(0)
    await expect(long).toHaveCSS("overflow-y", "auto")
    expect(await long.evaluate((node) => node.clientHeight)).toBe(await short.evaluate((node) => node.clientHeight))
    expect(await long.evaluate((node) => {
      node.scrollTop = node.scrollHeight
      return node.scrollTop
    })).toBe(16)
    await blocks.last().getByRole("button", { name: "Copy", exact: true }).click()
    await expect.poll(() => page.evaluate(async () => (await navigator.clipboard.readText()).trimEnd().replaceAll("\r\n", "\n"))).toBe(lines.join("\n"))
  }
})

story("keeps wide assistant tables scrollable and separates headings, quotes and nested lists", async ({ page }) => {
  const text = [
    "# 发布计划",
    "## 检查结果",
    "",
    "| 项目 | 状态 | 数量 | 开始日期 | 完成日期 | 备注 |",
    "| --- | :---: | ---: | --- | --- | --- |",
    "| 登录 | 完成 | 12 | 周一 | 周二 | 通过 |",
    "",
    "> 先在测试环境验证。",
    "",
    "### 下一步",
    "",
    "- 检查日志",
    "  - 核对时间",
    "- 部署",
  ].join("\n")
  await page.setViewportSize({ width: 390, height: 800 })
  await page.evaluate(
    async ({ fixture, text }) => {
      const { mountMarkdown } = await import(fixture)
      await mountMarkdown({ text, assistantReply: true })
    },
    { fixture, text },
  )
  const body = page.getByTestId("markdown-fixture").locator('[data-slot="text-part-body"]')
  const table = body.locator('[data-component="markdown-table"]')
  await expect(table).toBeVisible()
  expect(await table.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true)
  expect(await body.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
  await expect(table.locator("th").first()).toHaveCSS("font-weight", "530")
  for (const selector of ["th", "td"]) {
    const cells = table.locator(selector)
    await expect(cells.nth(0)).toHaveCSS("text-align", "start")
    await expect(cells.nth(1)).toHaveCSS("text-align", "center")
    await expect(cells.nth(2)).toHaveCSS("text-align", "right")
  }
  await expect(body.locator("blockquote")).toHaveCSS("border-inline-start-width", "3px")
  await expect(body.locator("ul ul")).toHaveCSS("list-style-type", "circle")
  await expect(body.locator("h1")).toHaveCSS("font-size", "18px")
  await expect(body.locator("h2")).toHaveCSS("font-size", "16px")
  await expect(body.locator("h3")).toHaveCSS("font-size", "15px")
  await page.setViewportSize({ width: 1000, height: 800 })
  expect(await table.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
})

story("keeps assistant prose readable and code controls clear of long commands", async ({ page }) => {
  const command = "printf '%s\\n' " + "x".repeat(180)
  const shortCode = "echo done"
  const replyText = [
    "The checks passed. " + "Use the steps below to reproduce the result. ".repeat(8).trim(),
    "",
    "## Checks",
    "",
    "Run the checks in this order.",
    "",
    "- Check the settings.",
    "- Keep the terminal open.",
    "",
    "```bash",
    command,
    "```",
    "",
    "```",
    shortCode,
    "```",
  ].join("\n")

  await page.setViewportSize({ width: 1200, height: 900 })
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"])
  await page.evaluate(
    async ({ fixture, replyText }) => {
      const { mountMarkdown } = await import(fixture)
      await mountMarkdown({ text: replyText, assistantReply: true })
    },
    { fixture, replyText },
  )

  const body = page.getByTestId("markdown-fixture").locator('[data-slot="text-part-body"]')
  const intro = body.getByText(/^The checks passed\./)
  await expect(intro).toBeVisible()
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  const spacing = await body.evaluate((node) => {
    const heading = node.querySelector("h2")!.getBoundingClientRect()
    const paragraphs = node.querySelectorAll("p")
    const intro = paragraphs[0]!.getBoundingClientRect()
    const section = paragraphs[1]!.getBoundingClientRect()
    return {
      width: node.getBoundingClientRect().width,
      introWidth: intro.width,
      beforeHeading: heading.top - intro.bottom,
      afterHeading: section.top - heading.bottom,
    }
  })
  expect(spacing.introWidth).toBeCloseTo(spacing.width)
  expect(spacing.beforeHeading).toBeGreaterThan(spacing.afterHeading)
  await expect(body.getByRole("listitem")).toHaveCount(2)

  await page.setViewportSize({ width: 390, height: 800 })
  const bash = body.locator('[data-component="markdown-code"][data-language="bash"]')
  const plain = body.locator('[data-component="markdown-code"]').filter({ hasText: shortCode })
  const copy = bash.getByRole("button", { name: "Copy", exact: true })
  const scroll = bash.locator("pre")
  await expect(scroll).toHaveText(command)
  await expect(scroll).toHaveAttribute("data-scrollable", "")
  await expect(copy).toBeVisible()
  await expect(bash.locator('[data-slot="markdown-copy-button"]')).toHaveCSS("opacity", "1")
  expect(await bash.evaluate((node) => getComputedStyle(node, "::before").content)).toBe('"bash"')
  expect(await plain.evaluate((node) => getComputedStyle(node, "::before").content)).toBe('"text"')
  expect(await bash.evaluate((node) => getComputedStyle(node, "::after").maskImage)).toContain("data:image/svg+xml")
  expect(await body.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
  expect(await scroll.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true)
  expect(await plain.locator("pre").evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
  await expect(scroll).toHaveCSS("scrollbar-width", "thin")
  await expect(scroll).toHaveCSS("font-size", "11px")
  await expect(scroll).toHaveCSS("border-block-start-width", "0px")
  await expect(scroll).toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
  await expect(plain.locator("pre")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
  const backgrounds = await body.evaluate((node) => {
    const sample = document.createElement("span")
    node.append(sample)
    try {
      sample.style.backgroundColor = "var(--v2-background-bg-base)"
      const prose = getComputedStyle(sample).backgroundColor
      sample.style.backgroundColor = "var(--v2-background-bg-layer-01)"
      return { prose, code: getComputedStyle(sample).backgroundColor }
    } finally {
      sample.remove()
    }
  })
  expect(backgrounds.code).not.toBe(backgrounds.prose)
  await expect(bash).toHaveCSS("background-color", backgrounds.code)
  await expect(plain).toHaveCSS("background-color", backgrounds.code)
  const blockBox = (await bash.boundingBox())!
  const scrollBox = (await scroll.boundingBox())!
  expect(scrollBox.y - blockBox.y).toBeLessThan(27)
  const copyBox = (await copy.boundingBox())!
  expect(copyBox.y + copyBox.height).toBeLessThanOrEqual(scrollBox.y)

  await copy.focus()
  await copy.press("Enter")
  await expect
    .poll(() =>
      page.evaluate(async () => (await navigator.clipboard.readText()).replaceAll("\r\n", "\n").replace(/\n$/, "")),
    )
    .toBe(command)
})

story("keeps the assistant heading and code toolbar in place while a fence streams", async ({ page }) => {
  const opening = "## Follow the output\n\n```bash\nprintf '%s' first\n"
  await page.setViewportSize({ width: 390, height: 800 })
  await page.evaluate(
    async ({ fixture, opening }) => {
      const { mountMarkdown } = await import(fixture)
      await mountMarkdown({ text: opening, streaming: true, assistantReply: true })
    },
    { fixture, opening },
  )

  const harness = page.getByTestId("markdown-fixture")
  const body = harness.locator('[data-slot="text-part-body"]')
  const heading = body.getByRole("heading", { name: "Follow the output" })
  const block = body.locator('[data-component="markdown-code"][data-language="bash"]')
  const copy = block.getByRole("button", { name: "Copy", exact: true })
  await expect(heading).toBeVisible()
  await expect(copy).toBeVisible()
  await expect(block.locator("pre")).toContainText("first")
  const background = await block.evaluate((node) => getComputedStyle(node).backgroundColor)
  await expect(block.locator("pre")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
  await page.evaluate(() => document.fonts.ready.then(() => undefined))

  const positions = () =>
    body.evaluate((node) => {
      const top = node.getBoundingClientRect().top
      return Array.from(node.querySelectorAll('h2, [data-slot="markdown-copy-button"], pre'), (element) =>
        Math.round(element.getBoundingClientRect().top - top),
      )
    })
  const before = await positions()
  await harness.getByLabel("Markdown text").fill(opening + "printf '%s' second\n")
  await expect(block.locator("pre")).toContainText("second")
  expect(await positions()).toEqual(before)

  await harness.getByLabel("Markdown text").fill(opening + "printf '%s' second\n```")
  await harness.getByLabel("Streaming").uncheck()
  await expect(body.locator('[data-component="markdown"]')).toHaveAttribute("data-markdown-ready", "")
  await expect(block.locator("pre")).toContainText("second")
  expect(await positions()).toEqual(before)
  await expect(block.locator("pre")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
  await expect(block).toHaveCSS("background-color", background)
})

story("keeps Markdown text selectable inside a container that disables selection", async ({ page }) => {
  await page.evaluate(async (fixture) => {
    document.body.style.userSelect = "none"
    const { mountMarkdown } = await import(fixture)
    await mountMarkdown({ text: "Selectable answer text" })
  }, fixture)

  await page.getByTestId("markdown-fixture").getByText("Selectable answer text").click({ clickCount: 3 })
  expect(await page.evaluate(() => getSelection()?.toString().trim())).toBe("Selectable answer text")
})

story("sanitizes raw HTML while preserving supported Markdown markup", async ({ page }) => {
  const result = await page.evaluate(async (fixture) => {
    const { sanitizeMarkdown } = await import(fixture)

    return [
      "<p><strong>Safe</strong> <em>formatting</em> <code>const x = 1</code></p>",
      '<script>alert(1)</script><style>body { display: none }</style><img src="safe.png" onerror="alert(2)"><a href="java&#x73;cript:alert(3)">unsafe</a>',
      '<a href="https://example.com" target="_blank" rel="nofollow">external</a><a href="/local">local</a>',
      '<form id="location" name="document"><input name="cookie"></form>',
      "<math><mrow><mi>x</mi><mo>+</mo><mn>1</mn></mrow></math>",
      '<svg viewBox="0 0 10 10"><path d="M0 0L10 10" onload="alert(4)"></path><script>alert(5)</script></svg>',
    ].map(sanitizeMarkdown)
  }, fixture)

  expect(result).toEqual([
    "<p><strong>Safe</strong> <em>formatting</em> <code>const x = 1</code></p>",
    '<img data-local-image="safe.png"><a>unsafe</a>',
    '<a href="https://example.com" target="_blank" rel="nofollow noopener noreferrer">external</a><a data-local-link="/local" role="link" tabindex="0">local</a>',
    '<form name="user-content-document" id="user-content-location"><input name="user-content-cookie"></form>',
    "<math><mrow><mi>x</mi><mo>+</mo><mn>1</mn></mrow></math>",
    '<svg viewBox="0 0 10 10"><path d="M0 0L10 10"></path></svg>',
  ])
})

story("drops hrefs that could leave the local machine", async ({ page }) => {
  const result = await page.evaluate(async (fixture) => {
    const { sanitizeMarkdown } = await import(fixture)

    return [
      sanitizeMarkdown('<a href="/&#9;/evil.com">tab</a>'),
      sanitizeMarkdown('<a href="/\\evil.com">backslash</a>'),
      sanitizeMarkdown('<a href="\\\\server\\share">unc</a>'),
      sanitizeMarkdown('<a href="%5Cserver%5Cshare">encoded</a>'),
      sanitizeMarkdown('<a href="file://server/share">file</a>'),
      sanitizeMarkdown('<a href="//example.com/x">external</a>'),
    ]
  }, fixture)

  expect(result).toEqual([
    "<a>tab</a>",
    "<a>backslash</a>",
    "<a>unc</a>",
    "<a>encoded</a>",
    "<a>file</a>",
    '<a href="//example.com/x">external</a>',
  ])
})

story("a selection over a local file link keeps click and the native context menu", async ({ page }) => {
  const result = await page.evaluate(async (fixture) => {
    const { mountMarkdown } = await import(fixture)
    const opened: string[] = []
    const menus: unknown[] = []
    await mountMarkdown({
      text: "[src/file.ts](src/file.ts)",
      openLocalFile: (path: string) => opened.push(path),
      localFileMenu: (target: { path: string; x: number; y: number }) => menus.push(target),
    })

    const link = await new Promise<HTMLAnchorElement>((resolve, reject) => {
      const started = Date.now()

      const check = () => {
        const found = document.querySelector<HTMLAnchorElement>('[data-testid="markdown-fixture"] a[data-local-link]')

        if (found) return resolve(found)

        if (Date.now() - started > 5000) return reject(new Error("local link did not render"))

        setTimeout(check, 10)
      }

      check()
    })

    const range = document.createRange()
    range.selectNodeContents(link)
    const selection = getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)

    const click = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })
    link.dispatchEvent(click)
    const menu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 20 })
    link.dispatchEvent(menu)

    const blocked = {
      opened: [...opened],
      menus: [...menus],
      click: click.defaultPrevented,
      menu: menu.defaultPrevented,
    }

    selection.removeAllRanges()
    const clickAgain = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })
    link.dispatchEvent(clickAgain)
    const menuAgain = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 20 })
    link.dispatchEvent(menuAgain)

    return {
      blocked,
      after: {
        opened: [...opened],
        menus: [...menus],
        click: clickAgain.defaultPrevented,
        menu: menuAgain.defaultPrevented,
      },
    }
  }, fixture)

  expect(result).toEqual({
    blocked: { opened: [], menus: [], click: false, menu: false },
    after: {
      opened: ["src/file.ts"],
      menus: [{ path: "src/file.ts", x: 10, y: 20 }],
      click: true,
      menu: true,
    },
  })
})

story("a nested provider can turn off an inherited local file menu", async ({ page }) => {
  const menus = await page.evaluate(async (fixture) => {
    const { mountMarkdown } = await import(fixture)
    const seen: unknown[] = []
    await mountMarkdown({
      text: "[src/file.ts](src/file.ts)",
      localFileMenu: (target: { path: string; x: number; y: number }) => seen.push(target),
      disableLocalFileMenu: true,
    })

    const link = await new Promise<HTMLAnchorElement>((resolve, reject) => {
      const started = Date.now()

      const check = () => {
        const found = document.querySelector<HTMLAnchorElement>('[data-testid="markdown-fixture"] a[data-local-link]')

        if (found) return resolve(found)

        if (Date.now() - started > 5000) return reject(new Error("local link did not render"))

        setTimeout(check, 10)
      }

      check()
    })

    link.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 20 }))

    return seen
  }, fixture)

  expect(menus).toEqual([])
})

story("keeps Markdown sanitization and link protections after Mermaid renders", async ({ page }) => {
  const result = await page.evaluate(async (fixture) => {
    const { renderMermaidSvg, sanitizeMarkdown } = await import(fixture)

    const html =
      '<a href="https://example.com" target="_blank" rel="nofollow">external</a><img src="safe.png" onerror="alert(1)">'

    const before = sanitizeMarkdown(html)
    const renders = []

    for (const source of [
      "flowchart LR\n A[Start] --> B[End]",
      "sequenceDiagram\n Alice->>Bob: Hello",
      '%%{init: {"flowchart": {"htmlLabels": true}}}%%\nflowchart LR\n A["<a href=\'https://example.com\' target=\'_blank\'>External</a>"] --> B[End]\n click A "https://example.com" _blank',
    ]) {
      const svg = await renderMermaidSvg(source)
      const document = new DOMParser().parseFromString(svg, "image/svg+xml")
      renders.push({
        root: document.documentElement.localName,
        text: document.documentElement.textContent,
        unsafe: document.querySelectorAll('script, [onerror], [onload], [href^="javascript:"]').length,
        links: Array.from(document.querySelectorAll("a")).map((link) => ({
          href: link.getAttribute("href"),
          target: link.getAttribute("target"),
          rel: link.getAttribute("rel"),
        })),
        markdown: sanitizeMarkdown(html),
      })
    }

    return {
      before,
      renders,
      invalid: await renderMermaidSvg("not a diagram"),
      afterInvalid: sanitizeMarkdown(html),
    }
  }, fixture)

  expect(result.before).toBe(
    '<a href="https://example.com" target="_blank" rel="nofollow noopener noreferrer">external</a><img data-local-image="safe.png">',
  )
  expect(result.renders).toEqual([
    { root: "svg", text: expect.stringContaining("Start"), unsafe: 0, links: [], markdown: result.before },
    { root: "svg", text: expect.stringContaining("Hello"), unsafe: 0, links: [], markdown: result.before },
    {
      root: "svg",
      text: expect.stringContaining("External"),
      unsafe: 0,
      links: [{ href: "https://example.com/", target: "_blank", rel: "noopener noreferrer" }],
      markdown: result.before,
    },
  ])
  expect(result.invalid).toBeUndefined()
  expect(result.afterInvalid).toBe(result.before)
})

for (const cached of [false, true]) {
  story(`decorates known inline paths before insertion with cached Markdown ${cached}`, async ({ page }) => {
    const initial = await page.evaluate(
      async ({ fixture, cached }) => {
        const { mountMarkdown } = await import(fixture)

        return mountMarkdown({
          text: "`src/file.ts` and `src/file.ts` and `missing.ts` and [`src/file.ts`](https://example.com)",
          cached,
          synchronousFiles: true,
        })
      },
      { fixture, cached },
    )

    expect(initial).toEqual([
      { text: "src/file.ts", kind: "path" },
      { text: "src/file.ts", kind: "path" },
      { text: "missing.ts", kind: null },
      { text: "src/file.ts", kind: null },
    ])
  })
}

story("does not report completed Markdown ready until all inline path checks settle", async ({ page }) => {
  const checks = await page.evaluateHandle(async (fixture) => {
    const { mountMarkdown } = await import(fixture)
    const existing = Promise.withResolvers<boolean>()
    const missing = Promise.withResolvers<boolean>()
    const requested: string[] = []
    await mountMarkdown({
      text: "`src/file.ts` and `src/file.ts` and `missing/file.ts`",
      localFileExists: (path: string) => {
        requested.push(path)

        return path === "src/file.ts" ? existing.promise : missing.promise
      },
    })

    return { requested, existing: () => existing.resolve(true), missing: () => missing.reject(new Error("Offline")) }
  }, fixture)

  const markdown = page.getByTestId("markdown-fixture").locator('[data-component="markdown"]')
  await expect(markdown.locator("code")).toHaveCount(3)
  expect(await checks.evaluate((state) => state.requested)).toEqual(["src/file.ts", "missing/file.ts"])
  await expect(markdown).not.toHaveAttribute("data-markdown-ready")
  await checks.evaluate((state) => state.existing())
  await expect(markdown.locator('code[data-inline-code-kind="path"]')).toHaveCount(2)
  await expect(markdown).not.toHaveAttribute("data-markdown-ready")
  await checks.evaluate((state) => state.missing())
  await expect(markdown).toHaveAttribute("data-markdown-ready", "")
  await expect(markdown.getByText("missing/file.ts", { exact: true })).not.toHaveAttribute("data-inline-code-kind")
  await checks.dispose()
})

story("ignores stale inline path results when completed Markdown is replaced", async ({ page }) => {
  const checks = await page.evaluateHandle(async (fixture) => {
    const { mountMarkdown } = await import(fixture)
    const first = Promise.withResolvers<boolean>()
    const next = Promise.withResolvers<boolean>()
    const requested: string[] = []
    await mountMarkdown({
      text: "Before `src/file.ts`",
      cached: true,
      localFileExists: (path: string) => {
        requested.push(path)

        return requested.length === 1 ? first.promise : next.promise
      },
    })

    return { requested, first: () => first.resolve(true), next: () => next.resolve(false) }
  }, fixture)

  const harness = page.getByTestId("markdown-fixture")
  const markdown = harness.locator('[data-component="markdown"]')
  await expect(markdown.locator("p")).toHaveText("Before src/file.ts")
  await expect(markdown).not.toHaveAttribute("data-markdown-ready")
  await harness.getByLabel("Markdown text").fill("Replacement `src/file.ts`")
  await expect(markdown.locator("p")).toHaveText("Replacement src/file.ts")
  expect(await checks.evaluate((state) => state.requested)).toEqual(["src/file.ts", "src/file.ts"])
  await checks.evaluate((state) => state.first())
  await expect(markdown).not.toHaveAttribute("data-markdown-ready")
  await checks.evaluate((state) => state.next())
  await expect(markdown).toHaveAttribute("data-markdown-ready", "")
  await expect(markdown.locator('code[data-inline-code-kind="path"]')).toHaveCount(0)
  await checks.dispose()
})

story("keeps streaming Markdown ready while a completed prefix waits for a path check", async ({ page }) => {
  const checks = await page.evaluateHandle(async (fixture) => {
    const { mountMarkdown } = await import(fixture)
    const existing = Promise.withResolvers<boolean>()
    const requested: string[] = []
    await mountMarkdown({
      text: "Completed `src/file.ts`.\n\nStreaming **answer**",
      streaming: true,
      localFileExists: (path: string) => {
        requested.push(path)

        return existing.promise
      },
    })

    return { requested, resolve: () => existing.resolve(true) }
  }, fixture)

  const harness = page.getByTestId("markdown-fixture")
  const markdown = harness.locator('[data-component="markdown"]')
  await expect(markdown.locator("strong")).toHaveText("answer")
  await expect(markdown).toHaveAttribute("data-markdown-ready", "")
  expect(await checks.evaluate((state) => state.requested)).toEqual(["src/file.ts"])
  await harness.getByLabel("Streaming").uncheck()
  await expect(markdown).not.toHaveAttribute("data-markdown-ready")
  await checks.evaluate((state) => state.resolve())
  await expect(markdown).toHaveAttribute("data-markdown-ready", "")
  await expect(markdown.locator('code[data-inline-code-kind="path"]')).toHaveText("src/file.ts")
  await checks.dispose()
})

story("mounts cached completed Markdown with sanitized HTML and decorations", async ({ page }) => {
  await page.evaluate(
    async ({ fixture, text }) => {
      const { mountMarkdown } = await import(fixture)
      await mountMarkdown({ text, cached: true })
    },
    {
      fixture,
      text: [
        "# Completed response",
        "`src/file.ts` and `missing.ts` and `https://example.com/docs` and [link](https://example.com)",
        '<img src="missing" onerror="alert(1)"><script>alert(2)</script><a href="javascript:alert(3)">unsafe</a>',
        "```ts\nconst answer = 42\n```",
      ].join("\n\n"),
    },
  )
  const harness = page.getByTestId("markdown-fixture")
  const markdown = harness.locator('[data-component="markdown"]')
  await expect(markdown).toHaveAttribute("data-markdown-ready", "")
  await expect(markdown.getByRole("heading")).toHaveText("Completed response")
  await expect(markdown.locator("script, [onerror], [href^='javascript:']")).toHaveCount(0)
  await expect(markdown.locator('code[data-inline-code-kind="path"]')).toHaveText("src/file.ts")
  await expect(markdown.locator('code[data-inline-code-kind="path"]')).toHaveCSS(
    "color",
    await resolvedColor(page, "--v2-text-text-code-path"),
  )
  await expect(markdown.locator('code[data-inline-code-kind="path"]')).toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
  await expect(markdown.getByRole("link", { name: "https://example.com/docs" })).toHaveAttribute("target", "_blank")
  await expect(markdown.getByRole("link", { name: "https://example.com/docs" })).toHaveAttribute(
    "rel",
    "noopener noreferrer",
  )
  await expect(markdown.locator("pre code")).toContainText("const answer = 42")
  await expect(markdown.getByRole("button", { name: "Copy", exact: true })).toBeVisible()
  await expect(markdown.locator("[data-markdown-word]")).toHaveCount(0)

  await harness.getByLabel("Markdown text").fill("## Replacement\n\n`new/file.ts`")
  await expect(markdown.getByRole("heading")).toHaveText("Replacement")
  await expect(markdown).toHaveAttribute("data-markdown-ready", "")
  await expect(markdown.locator("pre, h1, a")).toHaveCount(0)
  await expect(markdown.locator('code[data-inline-code-kind="path"]')).toHaveText("new/file.ts")
  await harness.getByRole("button", { name: "Toggle Markdown" }).click()
  await expect(markdown).toHaveCount(0)
  await harness.getByRole("button", { name: "Toggle Markdown" }).click()
  await expect(markdown.getByRole("heading")).toHaveText("Replacement")
  await expect(markdown).toHaveAttribute("data-markdown-ready", "")
  await harness.getByLabel("Markdown text").fill("")
  await expect(markdown).toBeEmpty()
  await expect(markdown).toHaveAttribute("data-markdown-ready", "")
})

story("shows a stable GitHub mark without changing link text or other sites", async ({ page }) => {
  await page.evaluate(async (fixture) => {
    const { mountMarkdown } = await import(fixture)
    await mountMarkdown({
      text: [
        "[#540](https://github.com/anomalyco/opencode/pull/540)",
        "[GitHub](https://github.com)",
        "[other site](https://example.com/docs)",
        "[lookalike](https://github.com.evil.example/pull/540)",
      ].join(" · "),
      cached: true,
    })
  }, fixture)

  const markdown = page.getByTestId("markdown-fixture").locator('[data-component="markdown"]')
  await expect(markdown).toHaveAttribute("data-markdown-ready", "")
  const github = markdown.getByRole("link", { name: "#540" })
  await expect(github).toHaveAttribute("href", "https://github.com/anomalyco/opencode/pull/540")
  await expect(github).toHaveText("#540")
  const mark = github.locator(".markdown-link-favicon[data-github]")
  expect(await mark.evaluate((icon) => getComputedStyle(icon, "::before").width)).toBe("14px")
  expect(await mark.evaluate((icon) => getComputedStyle(icon, "::before").maskImage)).toContain("data:image/svg+xml")
  await expect(mark.locator("img")).toHaveCount(0)
  await expect(
    markdown.getByRole("link", { name: "GitHub" }).locator(".markdown-link-favicon[data-github]"),
  ).toHaveCount(1)

  for (const name of ["other site", "lookalike"]) {
    await expect(markdown.getByRole("link", { name }).locator(".markdown-link-favicon[data-github]")).toHaveCount(0)
  }
})

for (const mode of ["cached", "streamed"] as const) {
  story(`keeps the whole label of a link that contains inline code (${mode})`, async ({ page }) => {
    await page.evaluate(
      async ({ fixture, mode }) => {
        const { mountMarkdown } = await import(fixture)
        await mountMarkdown({
          text: [
            "Console [removes `providerCost` from managed standard and Go events](https://github.com/anomalyco/opencode/pull/1) **before** [writing them to the log queue](https://github.com/anomalyco/opencode/pull/2).",
            "[`providerCost`](https://github.com/anomalyco/opencode/pull/3) and [`https://example.com/code`](https://example.com/target)",
          ].join("\n\n"),
          cached: mode === "cached",
          streaming: mode === "streamed",
        })
      },
      { fixture, mode },
    )

    const harness = page.getByTestId("markdown-fixture")
    const markdown = harness.locator('[data-component="markdown"]')

    if (mode === "streamed") await harness.getByLabel("Streaming").uncheck()
    await expect(markdown).toHaveAttribute("data-markdown-ready", "")

    const mixed = markdown.getByRole("link", { name: "removes providerCost from managed standard and Go events" })
    await expect(mixed).toHaveAttribute("href", "https://github.com/anomalyco/opencode/pull/1")
    await expect(mixed.locator("code")).toHaveText("providerCost")
    await expect(mixed.locator(".markdown-link-favicon[data-github]")).toHaveCount(1)
    await expect(markdown.getByRole("link", { name: "writing them to the log queue" })).toHaveAttribute(
      "href",
      "https://github.com/anomalyco/opencode/pull/2",
    )
    await expect(markdown.locator("p").first()).toHaveText(
      "Console removes providerCost from managed standard and Go events before writing them to the log queue.",
    )

    const code = markdown.getByRole("link", { name: "providerCost", exact: true })
    await expect(code).toHaveAttribute("href", "https://github.com/anomalyco/opencode/pull/3")
    await expect(code.locator("code")).toHaveText("providerCost")
    await expect(markdown.getByRole("link", { name: "https://example.com/code" })).toHaveAttribute(
      "href",
      "https://example.com/target",
    )
  })
}

for (const theme of ["light", "dark"]) {
  story(`styles inline code inside a link like the link label in ${theme}`, async ({ mount, page }) => {
    await mount("components-markdown--complete-response", { globals: { theme } })
    await expect(page.locator("html")).toHaveClass(new RegExp(theme))
    await page.evaluate(async (fixture) => {
      const { mountMarkdown } = await import(fixture)
      await mountMarkdown({
        text: "[removes `providerCost` from events](https://github.com/anomalyco/opencode/pull/1) and `plainCode`",
        cached: true,
      })
    }, fixture)

    const markdown = page.getByTestId("markdown-fixture").locator('[data-component="markdown"]')
    await expect(markdown).toHaveAttribute("data-markdown-ready", "")
    const link = markdown.getByRole("link", { name: "removes providerCost from events" })
    const code = link.locator("code")

    const style = () =>
      code.evaluate((code) => {
        const style = getComputedStyle(code)

        return {
          color: style.color,
          background: style.backgroundColor,
          padding: style.padding,
          font: style.fontFamily,
        }
      })

    const plain = await markdown.locator("code", { hasText: "plainCode" }).evaluate((code) => {
      const style = getComputedStyle(code)

      return { color: style.color, backgroundColor: style.backgroundColor, fontFamily: style.fontFamily }
    })

    expect(await style()).toEqual({
      color: await resolvedColor(page, "--v2-text-text-accent"),
      background: "rgba(0, 0, 0, 0)",
      padding: "0px",
      font: plain.fontFamily,
    })
    expect(plain.backgroundColor).not.toBe("rgba(0, 0, 0, 0)")
    expect(plain.color).not.toBe(await resolvedColor(page, "--v2-text-text-accent"))

    await link.hover()
    await expect(link).toHaveCSS("text-decoration-line", "underline")
    const hover = await resolvedColor(page, "--v2-text-text-accent-hover")
    await expect.poll(async () => (await style()).color).toBe(hover)
  })
}

story("keeps favicon space stable across loading and failure without fetching private hosts", async ({ page }) => {
  const requested: string[] = []
  let release: () => void = () => undefined
  const loading = new Promise<void>((resolve) => (release = resolve))
  await page.route("https://www.google.com/s2/favicons?**", async (route) => {
    requested.push(route.request().url())

    if (route.request().url().includes("developer.mozilla.org")) await loading

    if (route.request().url().includes("broken.example.org")) return route.abort()
    await route.fulfill({ status: 200, contentType: "image/png", body: png })
  })

  await page.evaluate(async (fixture) => {
    const { mountMarkdown } = await import(fixture)
    await mountMarkdown({
      text: [
        "[docs](https://developer.mozilla.org/docs)",
        "[missing](https://broken.example.org/docs)",
        "[private](http://localhost:8080/docs)",
        "[GitHub](https://github.com/anomalyco/opencode)",
      ].join(" · "),
      cached: true,
    })
  }, fixture)

  const markdown = page.getByTestId("markdown-fixture").locator('[data-component="markdown"]')
  await expect(markdown).toHaveAttribute("data-markdown-ready", "")
  const docs = markdown.getByRole("link", { name: "docs" })
  const mark = docs.locator(".markdown-link-favicon")

  const artwork = (mark: Locator) =>
    mark.evaluate((icon) => {
      const style = getComputedStyle(icon, "::before")

      return { mask: style.maskImage, background: style.backgroundImage }
    })

  await expect.poll(() => requested.some((url) => url.includes("developer.mozilla.org"))).toBe(true)
  await expect(mark).not.toHaveAttribute("data-loaded", "")
  expect((await artwork(mark)).mask).toContain("data:image/svg+xml")
  expect((await mark.boundingBox())?.width).toBe(14)
  // A late web font swap also changes the link width; measure after fonts settle.
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  const width = await docs.evaluate((link) => link.getBoundingClientRect().width)
  release()
  await expect(mark).toHaveAttribute("data-loaded", "")
  expect(await artwork(mark)).toEqual({
    mask: "none",
    background: expect.stringContaining("https://www.google.com/s2/favicons?domain=developer.mozilla.org"),
  })
  await expect(mark.locator("img")).toBeHidden()
  expect(await docs.evaluate((link) => link.getBoundingClientRect().width)).toBe(width)

  const missing = markdown.getByRole("link", { name: "missing" }).locator(".markdown-link-favicon")
  await expect(missing).not.toHaveAttribute("data-loaded", "")
  expect((await artwork(missing)).mask).toContain("data:image/svg+xml")
  await expect(markdown.getByRole("link", { name: "private" }).locator(".markdown-link-favicon img")).toHaveCount(0)
  await expect(markdown.getByRole("link", { name: "GitHub" }).locator(".markdown-link-favicon img")).toHaveCount(0)

  // Routing disables the browser cache, so a loaded favicon's CSS artwork requests its URL again here. That includes
  // the story's own example.com link, whose favicon can load before this route exists and its artwork after.
  const domains = new Set(requested.map((url) => new URL(url).searchParams.get("domain")))
  domains.delete("example.com")

  expect(domains).toEqual(new Set(["developer.mozilla.org", "broken.example.org"]))
  expect(requested.every((url) => !url.includes("localhost") && !url.includes("github.com"))).toBe(true)
})

story("keeps link icons on the same line as the start of their label", async ({ page }) => {
  await page.route("https://www.google.com/s2/favicons?**", (route) =>
    route.fulfill({ status: 200, contentType: "image/png", body: png }),
  )
  await page.evaluate(async (fixture) => {
    const { mountMarkdown } = await import(fixture)
    await mountMarkdown({
      text: [
        "Read the [MDN reference](https://developer.mozilla.org/docs) and",
        "[#540](https://github.com/anomalyco/opencode/pull/540) then",
        "https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/white-space/long-path",
      ].join(" "),
      cached: true,
    })
  }, fixture)
  const markdown = page.getByTestId("markdown-fixture").locator('[data-component="markdown"]')
  await expect(markdown).toHaveAttribute("data-markdown-ready", "")
  await expect(markdown.locator(".markdown-link-favicon img")).toHaveCount(2)
  await page.evaluate(() => document.fonts.ready.then(() => undefined))

  const result = await markdown.evaluate((root: HTMLElement) => {
    const links = Array.from(root.querySelectorAll<HTMLAnchorElement>("a.external-link"))

    // An icon is orphaned when the link's first line fragment, which holds the icon, sits above the label's first glyph.
    const orphaned = (link: HTMLAnchorElement) => {
      const text = document.createTreeWalker(link, NodeFilter.SHOW_TEXT).nextNode()!
      const range = document.createRange()
      range.setStart(text, 0)
      range.setEnd(text, 1)

      return range.getBoundingClientRect().top - link.getClientRects()[0].top > 1
    }

    const widths = Array.from({ length: 400 }, (_, index) => 120 + index).filter((width) => {
      root.style.width = `${width}px`

      return links.some(orphaned)
    })

    root.style.width = "160px"

    return { widths, long: links[2].getClientRects().length }
  })

  expect(result.widths).toEqual([])
  expect(result.long).toBeGreaterThan(1)
})

story("selects the whole paragraph on triple click across link icons", async ({ page }) => {
  await page.route("https://www.google.com/s2/favicons?**", (route) =>
    route.fulfill({ status: 200, contentType: "image/png", body: png }),
  )
  await page.evaluate(async (fixture) => {
    const { mountMarkdown } = await import(fixture)
    await mountMarkdown({
      text: "The release is running ([run 41750815701](https://github.com/anomalyco/strobe/actions/runs/41750815701)), see [MDN](https://developer.mozilla.org/docs) for more.",
      cached: true,
    })
  }, fixture)
  const markdown = page.getByTestId("markdown-fixture").locator('[data-component="markdown"]')
  await expect(markdown).toHaveAttribute("data-markdown-ready", "")
  await expect(markdown.locator(".markdown-link-favicon img[data-loaded]")).toHaveCount(1)

  // Click the plain text after the last link, so the selection has to extend back across both icons.
  const point = await markdown.evaluate((root: HTMLElement) => {
    const text = root.querySelector("p")!.lastChild!
    const range = document.createRange()
    range.setStart(text, text.textContent!.indexOf("more"))
    range.setEnd(text, text.textContent!.indexOf("more") + 4)
    const box = range.getBoundingClientRect()

    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  })

  await page.mouse.click(point.x, point.y, { clickCount: 3 })

  expect(await page.evaluate(() => getSelection()?.toString().trim())).toBe(
    "The release is running (run 41750815701), see MDN for more.",
  )
})

story("scrolls fragment links to their heading inside the document's scroller", async ({ page }) => {
  await page.evaluate(async (fixture) => {
    const { mountMarkdown } = await import(fixture)
    const filler = Array.from({ length: 40 }, (_, index) => `Paragraph ${index}`).join("\n\n")
    await mountMarkdown({
      text: `See [Host services](#host-services) and [the second usage](#usage-1).\n\n## Usage\n\n${filler}\n\n## Host services\n\n${filler}\n\n## Usage\n\n${filler}`,
    })
    const host = document.querySelector<HTMLElement>('[data-testid="markdown-fixture"]')!
    host.style.height = "240px"
    host.style.overflowY = "auto"
  }, fixture)
  const host = page.getByTestId("markdown-fixture")
  const markdown = host.locator('[data-component="markdown"]')
  await expect(markdown).toHaveAttribute("data-markdown-ready", "")
  const url = page.url()

  const offset = (index: number) =>
    host.evaluate(
      (host, index) =>
        host.querySelectorAll("h2")[index]!.getBoundingClientRect().top - host.getBoundingClientRect().top,
      index,
    )

  await expect(markdown.getByRole("link", { name: "Host services" })).not.toHaveAttribute("target", "_blank")
  await markdown.getByRole("link", { name: "Host services" }).click()
  await expect.poll(() => offset(1)).toBeCloseTo(0, 0)

  await host.evaluate((host) => host.scrollTo({ top: 0 }))
  await markdown.getByRole("link", { name: "the second usage" }).click()
  await expect.poll(() => offset(2)).toBeCloseTo(0, 0)
  expect(page.url()).toBe(url)
})

async function resolvedColor(page: Page, token: string) {
  return page.evaluate((token) => {
    const probe = document.createElement("span")
    probe.style.color = `var(${token})`
    document.body.append(probe)
    const color = getComputedStyle(probe).color
    probe.remove()

    return color
  }, token)
}

story("keeps inline code backgrounds 18px tall", async ({ page }) => {
  await page.evaluate(async (fixture) => {
    const { mountMarkdown } = await import(fixture)
    await mountMarkdown({ text: "`value` and `src/file.ts`" })
  }, fixture)
  const code = page.getByTestId("markdown-fixture").locator(":not(pre) > code")
  await expect(code).toHaveCount(2)
  await expect(code.nth(1)).toHaveAttribute("data-inline-code-kind", "path")
  expect(
    await code.evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().height)),
  ).toEqual([18, 18])
})

story("keeps inline code geometry when a completed stream turns it into a file link", async ({ page }) => {
  await page.evaluate(async (fixture) => {
    const { mountMarkdown } = await import(fixture)
    await mountMarkdown({ text: "Edit `src/file.ts` to fix it", streaming: true })
  }, fixture)
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  const harness = page.getByTestId("markdown-fixture")
  const code = harness.locator(":not(pre) > code")
  await expect(code).toHaveText("src/file.ts")
  await expect(code).not.toHaveAttribute("data-inline-code-kind")

  const geometry = () =>
    code.evaluate((element) => {
      const next = document.createRange()
      next.selectNodeContents(element.nextSibling!)
      const box = element.getBoundingClientRect()

      return { left: box.left, right: box.right, next: next.getBoundingClientRect().left }
    })

  const before = await geometry()
  await harness.getByLabel("Streaming").uncheck()
  await expect(code).toHaveAttribute("data-inline-code-kind", "path")
  expect(await geometry()).toEqual(before)
})

story("shares in-flight Markdown rendering without overwriting a reclaimed cache entry", async ({ page }) => {
  const result = await page.evaluate(async (fixture) => {
    const { getCachedMarkdown, renderCachedMarkdown } = await import(fixture)
    const raw = "**Shared result**"
    const first = renderCachedMarkdown({ raw, src: raw }, "in-flight")
    const second = renderCachedMarkdown({ raw, src: raw }, "in-flight")
    const [left, right] = await Promise.all([first, second])
    const abandoned = renderCachedMarkdown({ raw: "abandoned", src: "abandoned" }, "in-flight")
    await renderCachedMarkdown({ raw, src: raw }, "in-flight")
    await abandoned

    return {
      shared: left === right,
      html: left.html,
      cached: getCachedMarkdown("in-flight") === left,
    }
  }, fixture)

  expect(result).toMatchObject({ shared: true, cached: true })
  expect(result.html).toContain("<strong>Shared result</strong>")
})

story("keeps an in-flight parse shared after a readiness check reads the cached entry", async ({ page }) => {
  const result = await page.evaluate(async (fixture) => {
    const { getCachedMarkdown, getReadyMarkdown, renderCachedMarkdown, touchCachedMarkdown } = await import(fixture)
    const previous = "**Previous answer**"
    touchCachedMarkdown("ready-check", { raw: previous, src: previous, hash: "previous", html: "<p>previous</p>" })
    const raw = "```typescript\nconst next = true\n```"
    const first = renderCachedMarkdown({ raw, src: raw }, "ready-check")
    // The timeline asks whether the cached answer is ready while the new one still parses.
    const ready = getReadyMarkdown({ raw: previous, src: previous }, "ready-check")
    const second = renderCachedMarkdown({ raw, src: raw }, "ready-check")
    const [left, right] = await Promise.all([first, second])

    return { ready: ready?.html, shared: left === right, cached: getCachedMarkdown("ready-check") === left }
  }, fixture)

  expect(result).toEqual({ ready: "<p>previous</p>", shared: true, cached: true })
})

story("settles an abandoned parse and permits immediate cache-key reuse", async ({ page }) => {
  const result = await page.evaluate(async (fixture) => {
    const { getCachedMarkdown, renderCachedMarkdown, MarkdownWorkerDisposedError } = await import(fixture)
    const controller = new AbortController()
    const raw = "```typescript\nconst abandoned = true\n```"

    const pending = renderCachedMarkdown({ raw, src: raw }, "released", controller.signal).catch(
      (error: Error) => error instanceof MarkdownWorkerDisposedError,
    )

    controller.abort()
    const rejected = await pending
    const empty = getCachedMarkdown("released") === undefined
    const replacement = "```typescript\nconst replacement = true\n```"
    const rendered = await renderCachedMarkdown({ raw: replacement, src: replacement }, "released")

    return { rejected, empty, cached: getCachedMarkdown("released") === rendered, html: rendered.html }
  }, fixture)

  expect(result).toMatchObject({ rejected: true, empty: true, cached: true })
  expect(result.html).toContain("replacement")
  expect(result.html).not.toContain("abandoned")
})

for (const owned of [true, false]) {
  story(
    `preserves a shared parse for ${owned ? "another mounted consumer" : "an explicit preload"}`,
    async ({ page }) => {
      const result = await page.evaluate(
        async ({ fixture, owned }) => {
          const { getCachedMarkdown, renderCachedMarkdown, MarkdownWorkerDisposedError } = await import(fixture)
          const first = new AbortController()
          const second = new AbortController()
          const raw = "```typescript\nconst shared = true\n```"

          const pending = renderCachedMarkdown({ raw, src: raw }, "shared-lifetime", first.signal).catch(
            (error: Error) => error instanceof MarkdownWorkerDisposedError,
          )

          let complete = false

          const survivor = renderCachedMarkdown(
            { raw, src: raw },
            "shared-lifetime",
            owned ? second.signal : undefined,
          ).then((value: { html: string }) => {
            complete = true

            return value
          })

          first.abort()
          const rejected = await pending
          const independent = !complete
          const rendered = await survivor
          second.abort()

          return {
            rejected,
            independent,
            cached: getCachedMarkdown("shared-lifetime") === rendered,
            html: rendered.html,
          }
        },
        { fixture, owned },
      )

      expect(result).toMatchObject({ rejected: true, independent: true, cached: true })
      expect(result.html).toContain("shared")
    },
  )
}

story("does not admit an already disposed Markdown consumer", async ({ page }) => {
  const result = await page.evaluate(async (fixture) => {
    const { getCachedMarkdown, renderCachedMarkdown, MarkdownWorkerDisposedError } = await import(fixture)
    const controller = new AbortController()
    controller.abort()
    const raw = "```typescript\nconst ignored = true\n```"

    const rejected = await renderCachedMarkdown({ raw, src: raw }, "already-disposed", controller.signal).then(
      () => false,
      (error: Error) => error instanceof MarkdownWorkerDisposedError,
    )

    return { rejected, empty: getCachedMarkdown("already-disposed") === undefined }
  }, fixture)

  expect(result).toEqual({ rejected: true, empty: true })
})

story("releases a timeline preload without cancelling a mounted shared consumer", async ({ page }) => {
  const result = await page.evaluate(async (fixture) => {
    const { getCachedMarkdown, preloadMarkdown, renderCachedMarkdown, MarkdownWorkerDisposedError } = await import(
      fixture
    )

    const controller = new AbortController()
    const raw = "```typescript\nconst preloaded = true\n```"

    const preload = preloadMarkdown(raw, "timeline-preload", controller.signal).then(
      () => false,
      (error: Error) => error instanceof MarkdownWorkerDisposedError,
    )

    const mounted = renderCachedMarkdown({ raw, src: raw }, "timeline-preload:0:full")
    controller.abort()
    const rejected = await preload
    const rendered = await mounted

    return { rejected, cached: getCachedMarkdown("timeline-preload:0:full") === rendered, html: rendered.html }
  }, fixture)

  expect(result).toMatchObject({ rejected: true, cached: true })
  expect(result.html).toContain("preloaded")
})

story("keeps a reopened cached answer recent under cache pressure", async ({ page }) => {
  await page.evaluate(async (fixture) => {
    const { mountMarkdown, touchCachedMarkdown } = await import(fixture)
    await mountMarkdown({ text: "**Cached answer**", cached: true })
    Array.from({ length: 199 }, (_, index) =>
      touchCachedMarkdown(`filler-${index}`, { raw: "filler", hash: "filler", html: "<p>filler</p>" }),
    )
  }, fixture)
  const harness = page.getByTestId("markdown-fixture")
  const markdown = harness.locator('[data-component="markdown"]')
  await expect(markdown.locator("strong")).toHaveText("Cached answer")
  await harness.getByRole("button", { name: "Toggle Markdown" }).click()
  await expect(markdown).toHaveCount(0)
  await harness.getByRole("button", { name: "Toggle Markdown" }).click()
  await expect(markdown.locator("strong")).toHaveText("Cached answer")

  const cached = await page.evaluate(async (fixture) => {
    const { getCachedMarkdown, touchCachedMarkdown } = await import(fixture)
    touchCachedMarkdown("newest", { raw: "newest", hash: "newest", html: "<p>newest</p>" })

    return getCachedMarkdown("markdown-test:0:full")?.raw
  }, fixture)

  expect(cached).toBe("**Cached answer**")
})

story("renders cached Mermaid blocks and falls back to code for invalid diagrams", async ({ page }) => {
  await page.evaluate(async (fixture) => {
    const { mountMarkdown } = await import(fixture)
    await mountMarkdown({ text: "```mermaid\nflowchart LR\n A[Start] --> B[End]\n```", cached: true })
  }, fixture)
  const harness = page.getByTestId("markdown-fixture")
  const markdown = harness.locator('[data-component="markdown"]')
  await expect(markdown.locator('[data-component="markdown-mermaid"] > svg.pele')).toBeVisible()
  await harness.getByRole("button", { name: "Toggle Markdown" }).click()
  await expect(markdown).toHaveCount(0)
  await harness.getByRole("button", { name: "Toggle Markdown" }).click()
  await expect(markdown.locator('[data-component="markdown-mermaid"] > svg')).toBeVisible()
  await harness.getByLabel("Markdown text").fill("```mermaid\nflowchart LR; A[broken\n```")
  await expect(markdown.locator('[data-component="markdown-mermaid"]')).toHaveCount(0)
  await expect(markdown.locator("pre code")).toBeVisible()
  await expect(markdown.locator("pre code")).toHaveText("flowchart LR; A[broken")
  await expect(markdown.getByRole("button", { name: "Copy", exact: true })).toBeVisible()
})

story("renders the trailing chunk while the stream is paused", async ({ page }) => {
  await page.evaluate(async (fixture) => {
    const { mountMarkdown } = await import(fixture)
    await mountMarkdown({ text: "Checking **the project** before running the comm", streaming: true, cached: true })
  }, fixture)
  const harness = page.getByTestId("markdown-fixture")
  const markdown = harness.locator('[data-component="markdown"]')
  await expect(markdown).toHaveAttribute("data-markdown-ready", "")
  await expect(markdown.locator("p")).toHaveText("Checking the project before running the comm")
  await harness.getByLabel("Markdown text").fill("Checking **the project** before running the command.")
  await expect(markdown.locator("p")).toHaveText("Checking the project before running the command.")
  await expect(markdown).toHaveAttribute("data-markdown-ready", "")
  await expect(markdown.locator("strong")).toHaveText("the project")
  await expect(harness.getByLabel("Streaming")).toBeChecked()
})

story("keeps live elements and selection when a stream completes and later changes", async ({ page }) => {
  await page.evaluate(async (fixture) => {
    const { mountMarkdown } = await import(fixture)
    await mountMarkdown({ text: "Hello **world**", streaming: true, synchronousFiles: true })
  }, fixture)
  const harness = page.getByTestId("markdown-fixture")
  const markdown = harness.locator('[data-component="markdown"]')
  const paragraph = markdown.locator("p")
  await expect(markdown.locator("[data-markdown-word]")).toHaveCount(2)
  await paragraph.evaluate((element) => element.setAttribute("data-retained", "true"))
  await harness.getByLabel("Markdown text").fill("Hello **world** again")
  await expect(markdown.locator("[data-markdown-word]")).toHaveCount(3)
  await expect(paragraph).toHaveAttribute("data-retained", "true")
  await expect(markdown.locator("[data-markdown-enter]")).not.toHaveCount(0)
  await paragraph.evaluate((element) => {
    const range = document.createRange()
    range.selectNodeContents(element.querySelector("strong")!)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    // Change the control without moving browser focus or selection.
    const input = document.querySelector<HTMLInputElement>('[data-testid="markdown-fixture"] input')!
    input.checked = false
    input.dispatchEvent(new Event("change", { bubbles: true }))
  })
  await expect(harness.getByLabel("Streaming")).not.toBeChecked()
  await expect(markdown).toHaveAttribute("data-markdown-ready", "")
  await expect(paragraph).toHaveAttribute("data-retained", "true")
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("world")
  await harness.getByLabel("Markdown text").fill("Changed **content** in `new/file.ts` and `new/file.ts`")
  await expect(paragraph).toHaveText("Changed content in new/file.ts and new/file.ts")
  await expect(markdown.locator('code[data-inline-code-kind="path"]')).toHaveText(["new/file.ts", "new/file.ts"])
  await expect(paragraph).toHaveAttribute("data-retained", "true")
  await expect(markdown.locator("[data-markdown-word]")).toHaveCount(0)
  await harness.getByRole("button", { name: "Toggle Markdown" }).click()
  await expect(markdown).toHaveCount(0)
})

story("replaces completed DOM before live rendering and retains streamed code copy actions", async ({ page }) => {
  await page.evaluate(async (fixture) => {
    const { mountMarkdown } = await import(fixture)
    await mountMarkdown({ text: "Initial **content**" })
  }, fixture)
  const harness = page.getByTestId("markdown-fixture")
  const markdown = harness.locator('[data-component="markdown"]')
  await expect(markdown.locator("p")).toHaveText("Initial content")
  await harness.getByLabel("Streaming").check()
  await harness.getByLabel("Markdown text").fill("Initial **content** continues")
  await expect(markdown.locator("p")).toHaveCount(1)
  await expect(markdown.locator("[data-markdown-word]")).toHaveCount(3)
  await harness.getByLabel("Markdown text").fill("```sh\necho hello\n")
  await expect(markdown.locator("pre code")).toHaveText("echo hello\n")
  await expect(markdown.locator("p")).toHaveCount(0)
  await expect(markdown.locator('[data-component="markdown-code"]')).toHaveAttribute("data-code-kind", "shell")
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"])
  await markdown.getByRole("button", { name: "Copy" }).click()
  await expect(markdown.getByRole("button", { name: "Copied" })).toBeVisible()
  expect((await page.evaluate(() => navigator.clipboard.readText())).replaceAll("\r\n", "\n")).toBe("echo hello\n")
  await harness.getByLabel("Streaming").uncheck()
  await expect(markdown.locator("[data-markdown-complete]")).toHaveAttribute("data-markdown-complete", "true")
  await expect(markdown.locator("pre code")).toHaveText("echo hello\n")
  await harness.getByLabel("Markdown text").fill("Replacement prose")
  await expect(markdown.locator("p")).toHaveText("Replacement prose")
  await expect(markdown.locator('pre, [data-slot="markdown-copy-button"]')).toHaveCount(0)
  await harness.getByRole("button", { name: "Toggle Markdown" }).click()
  await expect(markdown).toHaveCount(0)
})

story("relabels streamed code copy actions when the language changes", async ({ page }) => {
  await page.evaluate(async (fixture) => {
    const { mountMarkdown } = await import(fixture)
    await mountMarkdown({ text: "```sh\necho hello\n", streaming: true })
  }, fixture)
  const harness = page.getByTestId("markdown-fixture")
  const markdown = harness.locator('[data-component="markdown"]')
  await expect(markdown.getByRole("button", { name: "Copy" })).toHaveCount(1)
  await harness.getByLabel("Markdown text").fill("```sh\necho hello\n```\n\nStreaming continues")
  await expect(markdown.locator("p")).toHaveText("Streaming continues")
  await harness.getByLabel("German").check()
  await expect(markdown.getByRole("button", { name: "Kopieren" })).toHaveCount(1)
  await expect(markdown.getByRole("button", { name: "Copy" })).toHaveCount(0)
})

story("matches the user bubble's Bash syntax colors before and after remounting", async ({ page }) => {
  const shell = '# Read the value\nprintf "%s\\n" "$value"'
  const opening = "```bash\n" + shell + "\n"
  const complete = opening + "```"
  await page.evaluate(
    async ({ fixture, opening, complete }) => {
      const { mountMarkdown } = await import(fixture)
      await mountMarkdown({ text: opening, streaming: true, assistantReply: true, userText: complete })
    },
    { fixture, opening, complete },
  )

  const harness = page.getByTestId("markdown-fixture")
  const user = harness.locator('[data-slot="user-message-code-block"] pre code')
  const reply = harness.locator('[data-slot="text-part-body"] pre code')
  // Full Markdown and streaming can split spans differently, so compare colors character by character.
  const colors = (code: Locator) =>
    code.locator("span[style]").evaluateAll((spans) =>
      spans.flatMap((span) => {
        const color = getComputedStyle(span).color
        return Array.from(span.textContent ?? "").filter((char) => char.trim()).map(() => color)
      }),
    )
  await expect(user).toHaveText(shell)
  await expect.poll(async () => new Set(await colors(user)).size).toBeGreaterThan(1)
  const expected = await colors(user)
  await expect(reply).toHaveText(shell)
  await expect.poll(() => colors(reply)).toEqual(expected)

  await harness.getByLabel("Markdown text").fill(complete)
  await harness.getByLabel("Streaming").uncheck()
  await expect(harness.locator('[data-slot="text-part-body"] [data-markdown-complete]')).toHaveAttribute(
    "data-markdown-complete",
    "true",
  )
  await expect.poll(() => colors(reply)).toEqual(expected)

  const toggle = harness.getByRole("button", { name: "Toggle Markdown" })
  await toggle.click()
  await expect(reply).toHaveCount(0)
  await toggle.click()
  await expect(reply).toHaveText(shell)
  await expect.poll(() => colors(reply)).toEqual(expected)
})

story("highlights streamed code across comment and string boundaries", async ({ page }) => {
  await page.evaluate(async (fixture) => {
    const { mountMarkdown } = await import(fixture)
    await mountMarkdown({ text: "```ts\n", streaming: true })
  }, fixture)
  const harness = page.getByTestId("markdown-fixture")
  const markdown = harness.locator('[data-component="markdown"]')
  const code = markdown.locator("pre code")
  const chunks = ["/* multi", "line\ncomment *", "/\nconst message = `hel", "lo ${1 + 2}`\n", "const pattern = /a+b/g"]

  for (let index = 1; index <= chunks.length; index++) {
    const text = chunks.slice(0, index).join("")
    await harness.getByLabel("Markdown text").fill(`\`\`\`ts\n${text}`)
    await expect(code).toHaveText(text)
  }

  await expect(code.locator('span[style*="color"]')).not.toHaveCount(0)
  await harness.getByLabel("Markdown text").fill(`\`\`\`ts\n${chunks.join("")}\n\`\`\``)
  await harness.getByLabel("Streaming").uncheck()
  await expect(markdown.locator("[data-markdown-complete]")).toHaveAttribute("data-markdown-complete", "true")
  await expect(code).toHaveText(chunks.join(""))
  await expect(code).toContainText("const pattern = /a+b/g")
  expect(
    await code
      .locator("span[style]")
      .evaluateAll((spans) => new Set(spans.map((span) => getComputedStyle(span).color)).size),
  ).toBeGreaterThan(1)
  await harness.getByRole("button", { name: "Toggle Markdown" }).click()
  await harness.getByRole("button", { name: "Toggle Markdown" }).click()
  await expect(code).toHaveText(chunks.join(""))
  await expect(code.locator('span[style*="color"]')).not.toHaveCount(0)
  await harness.getByLabel("Markdown text").fill("```unknown-language\n<plain> & text\n```")
  await expect(code).toHaveText("<plain> & text")
  await expect(code.locator("plain")).toHaveCount(0)
})

story("highlights every block of a streamed answer with more than 200 code blocks", async ({ page }) => {
  // The worker client used to keep 200 highlight keys and dispose the oldest, rejecting block 1's highlight in flight.
  const blocks = Array.from({ length: 205 }, (_, index) => `\`\`\`ts\nconst value${index} = ${index}\n\`\`\``)
  const text = blocks.join("\n\n")

  await page.evaluate(
    async ({ fixture, text }) => {
      const { mountMarkdown } = await import(fixture)
      await mountMarkdown({ text, streaming: true })
    },
    { fixture, text },
  )
  const markdown = page.getByTestId("markdown-fixture").locator('[data-component="markdown"]')
  await expect(markdown).toHaveAttribute("data-markdown-ready", "")
  const code = markdown.locator("pre code")
  await expect(code).toHaveCount(205)
  await expect(code.first().locator('span[style*="color"]')).not.toHaveCount(0)
  await expect(code.last().locator('span[style*="color"]')).not.toHaveCount(0)
})

story("preserves streamed math through completion and a fresh render", async ({ page }) => {
  await page.evaluate(async (fixture) => {
    const { mountMarkdown } = await import(fixture)
    await mountMarkdown({ text: "Formula: \\(P(x_{t+1})\\)", streaming: true })
  }, fixture)
  const harness = page.getByTestId("markdown-fixture")
  const markdown = harness.locator('[data-component="markdown"]')
  await expect(markdown.locator(".katex")).toHaveCount(1)
  await expect(markdown.locator(".katex-mathml")).toContainText("P(x_{t+1})")
  expect(await markdown.locator(".katex").evaluate((element) => element.nextSibling?.textContent ?? "")).toBe("")
  await harness.getByLabel("Markdown text").fill("Formula: \\(P(x_{t+1})\\) and \\(w^{*}\\).\n\n$$\nx^2 + y^2\n$$\n")
  await expect(markdown.locator(".katex")).toHaveCount(3)
  await expect(markdown.locator(".katex-display")).toHaveCount(1)
  await expect(markdown.locator(".katex-mathml")).toContainText(["P(x_{t+1})", "w^{*}", "x^2 + y^2"])
  await expect(markdown.locator(".katex-error, em, strong")).toHaveCount(0)
  await harness.getByLabel("Streaming").uncheck()
  await expect(markdown.locator(".katex")).toHaveCount(3)
  await harness.getByRole("button", { name: "Toggle Markdown" }).click()
  await harness.getByRole("button", { name: "Toggle Markdown" }).click()
  await expect(markdown.locator(".katex")).toHaveCount(3)
  await expect(markdown.locator(".katex-display")).toHaveCount(1)
  await expect(markdown.locator(".katex-error")).toHaveCount(0)
})

for (const theme of ["light", "dark"]) {
  story(`renders class and connected subgraph diagrams in ${theme}`, async ({ mount, page }) => {
    await page.setViewportSize({ width: 390, height: 900 })
    await mount("components-markdown--complete-response", { globals: { theme } })
    await expect(page.locator("html")).toHaveClass(new RegExp(theme))
    await page.evaluate(async (fixture) => {
      const { mountMarkdown } = await import(fixture)
      await mountMarkdown({
        text: [
          "```mermaid\nclassDiagram\nAnimal <|-- Duck\nAnimal : +int age\nDuck : +swim()\n```",
          "```mermaid\nflowchart LR\nsubgraph Input\ndirection TB\nA[Prompt] --> B[Parse]\nend\nsubgraph Output\ndirection TB\nC[Render] --> D[Display]\nend\nB --> C\n```",
        ].join("\n\n"),
        streaming: true,
      })
    }, fixture)
    const harness = page.getByTestId("markdown-fixture")
    const diagrams = harness.locator('[data-component="markdown-mermaid"] > svg')
    await expect(diagrams).toHaveCount(2)
    await expect(diagrams.nth(0)).toBeVisible()
    await expect(diagrams.nth(0)).toContainText("swim()")
    await expect(diagrams.nth(1)).toBeVisible()
    await expect(diagrams.nth(1)).toContainText("Display")
    await expect(diagrams.nth(1).locator(".pele-edge")).toHaveCount(3)
    await expect(harness.locator('[data-mermaid-ready="true"] > pre:visible')).toHaveCount(0)
    await harness.getByLabel("Streaming").uncheck()
    await expect(diagrams).toHaveCount(2)
    await expect(diagrams.nth(0)).toBeVisible()
    await expect(diagrams.nth(1)).toBeVisible()
  })
}

for (const streaming of [false, true]) {
  story(
    `loads local images in ${streaming ? "streaming" : "cached"} Markdown and releases their URLs`,
    async ({ page }) => {
      const requests: string[] = []
      await page.route("**/api/fs/read/**", async (route) => {
        expect(route.request().headers().authorization).toBe(
          `Basic ${Buffer.from("opencode:fixture").toString("base64")}`,
        )
        requests.push(route.request().url())
        await route.fulfill({ contentType: "image/png", body: png })
      })
      await page.evaluate(
        async ({ fixture, streaming }) => {
          const { mountMarkdown } = await import(fixture)
          await mountMarkdown({
            text: "![Chart](C:/tmp/chart%20one.png)\n\n![Again](C:/tmp/chart%20one.png)",
            streaming,
            cached: !streaming,
            images: true,
          })
        },
        { fixture, streaming },
      )
      const harness = page.getByTestId("markdown-fixture")
      const image = harness.getByRole("button", { name: "Chart", exact: true })
      await expect.poll(() => image.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1)
      await expect(harness.getByRole("button", { name: "Again", exact: true })).toHaveAttribute("src", /^blob:/)
      expect(requests).toHaveLength(1)
      expect(new URL(requests[0]).searchParams.get("location[directory]")).toBe("C:/tmp/")
      const url = await image.getAttribute("src")
      await harness.getByLabel("Streaming").uncheck()
      await expect(harness.locator('[data-component="markdown"]')).toHaveAttribute("data-markdown-ready", "")
      await expect(image).toHaveAttribute("src", url!)
      await harness.getByLabel("Markdown text").fill("![Replacement](./images/next.png)")
      await expect
        .poll(() =>
          harness
            .getByRole("button", { name: "Replacement" })
            .evaluate((image: HTMLImageElement) => image.naturalWidth),
        )
        .toBe(1)
      expect(requests).toHaveLength(2)
      expect(
        await page.evaluate(
          (url) =>
            fetch(url!).then(
              () => false,
              () => true,
            ),
          url,
        ),
      ).toBe(true)
      const next = await harness.getByRole("button", { name: "Replacement" }).getAttribute("src")
      await harness.getByRole("button", { name: "Toggle Markdown" }).click()
      await expect(harness.locator("img")).toHaveCount(0)
      expect(
        await page.evaluate(
          (url) =>
            fetch(url!).then(
              () => false,
              () => true,
            ),
          next,
        ),
      ).toBe(true)
    },
  )
}

story("keeps remote images browser-owned and rejects unsafe image sources", async ({ page }) => {
  await page.route("https://images.example/chart.png", (route) => {
    expect(route.request().headers().authorization).toBeUndefined()

    return route.fulfill({ contentType: "image/png", body: png })
  })
  await page.evaluate(async (fixture) => {
    const { mountMarkdown } = await import(fixture)
    await mountMarkdown({
      images: true,
      text: '<img alt="Remote" src="https://images.example/chart.png"><img alt="Unsafe" src="javascript:alert(1)" onerror="alert(2)" data-local-image="/tmp/forged.png">',
    })
  }, fixture)
  const harness = page.getByTestId("markdown-fixture")
  await expect
    .poll(() =>
      harness.getByRole("button", { name: "Remote" }).evaluate((image: HTMLImageElement) => image.naturalWidth),
    )
    .toBe(1)
  await expect(harness.getByRole("button", { name: "Remote" })).toHaveAttribute(
    "src",
    "https://images.example/chart.png",
  )
  await expect(harness.locator("[onerror], [src^='javascript:'], [data-local-image]")).toHaveCount(0)
})

story("keeps scripts and external resources inactive inside local SVG images", async ({ page }) => {
  const external: string[] = []
  await page.context().route("https://images.example/**", async (route) => {
    external.push(route.request().url())
    await route.abort()
  })
  await page.route("**/api/fs/read/chart.svg?*", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32">
        <script>parent.document.title = "image-script-ran"; fetch("https://images.example/script")</script>
        <image href="https://images.example/nested.png" width="32" height="32" />
        <rect width="32" height="32" fill="green" />
      </svg>`,
    }),
  )
  await page.evaluate(async (fixture) => {
    const { mountMarkdown } = await import(fixture)
    await mountMarkdown({ images: true, text: "![SVG](Z:/charts/chart.svg)" })
  }, fixture)
  const image = page.getByTestId("markdown-fixture").getByRole("button", { name: "SVG" })
  await expect.poll(() => image.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(32)
  await expect(image).toHaveAttribute("src", /^data:image\/svg\+xml;/)
  await expect(page).not.toHaveTitle("image-script-ran")
  expect(external).toEqual([])
  // Opening an image as a document must not give its contents the app's origin.
  const preview = await page.context().newPage()
  await preview.goto((await image.getAttribute("src"))!)
  expect(await preview.evaluate(() => location.origin)).toBe("null")
  await preview.close()
})

story("loads file URLs and Windows paths, and leaves unreadable images as alt text", async ({ page }) => {
  const requested = new Set<string>()
  await page.route("**/api/fs/read/**", async (route) => {
    const url = new URL(route.request().url())
    requested.add(url.pathname)
    await route.fulfill(
      url.pathname.endsWith("missing.png")
        ? { status: 404, body: "Not found" }
        : { contentType: "image/png", body: png },
    )
  })
  await page.evaluate(async (fixture) => {
    const { mountMarkdown } = await import(fixture)
    await mountMarkdown({
      images: true,
      // Marked percent-encodes the backslashes of a Windows image path, here inside a table cell.
      text: "![Available](file:///C:/tmp/chart%25.png)\n\n![Unavailable](file:///tmp/missing.png)\n\n| Windows |\n| --- |\n| ![Windows](C:\\tmp\\windows.png) |",
    })
  }, fixture)
  const harness = page.getByTestId("markdown-fixture")

  for (const name of ["Available", "Windows"])
    await expect
      .poll(() =>
        harness.getByRole("button", { name, exact: true }).evaluate((image: HTMLImageElement) => image.naturalWidth),
      )
      .toBe(1)
  await expect
    .poll(() => [...requested].sort())
    .toEqual(["/api/fs/read/chart%25.png", "/api/fs/read/missing.png", "/api/fs/read/windows.png"])
  await expect(harness.getByRole("button", { name: "Unavailable" })).not.toHaveAttribute("src")
  await harness.getByLabel("Markdown text").fill("Still usable")
  await expect(harness.locator('[data-component="markdown"]')).toHaveText("Still usable")
})

async function copySelection(page: Page, select: "markdown" | "harness") {
  await page.evaluate((select) => {
    const harness = document.querySelector('[data-testid="markdown-fixture"]')!
    const range = document.createRange()
    range.selectNodeContents(select === "markdown" ? harness.querySelector('[data-component="markdown"]')! : harness)
    getSelection()!.removeAllRanges()
    getSelection()!.addRange(range)
    document.addEventListener(
      "copy",
      (event) => {
        document.body.dataset.copiedText = event.clipboardData?.getData("text/plain")
        document.body.dataset.copiedHtml = event.clipboardData?.getData("text/html")
      },
      { once: true },
    )
  }, select)
  await page.keyboard.press("ControlOrMeta+C")

  return page.evaluate(() => ({ text: document.body.dataset.copiedText, html: document.body.dataset.copiedHtml }))
}

story("copies selected Markdown as semantic HTML without theme or highlight colours", async ({ page }) => {
  await page.evaluate(async (fixture) => {
    document.body.style.color = "rgb(237, 237, 237)"
    const { mountMarkdown } = await import(fixture)
    await mountMarkdown({
      text: "## Answer\n\nSome **bold** and [docs](https://opencode.ai/docs).\n\n- one\n- two\n\n```ts\nconst value = 42\n```",
    })
  }, fixture)
  const harness = page.getByTestId("markdown-fixture")
  await expect(harness.locator('[data-component="markdown"]')).toHaveAttribute("data-markdown-ready", "")
  await expect(harness.locator("pre code span[style]").first()).toBeAttached()

  const copied = await copySelection(page, "markdown")

  expect(copied.text).toContain("Some bold and docs.")
  expect(copied.text).toContain("const value = 42")
  expect(copied.html).toContain("<h2>Answer</h2>")
  expect(copied.html).toContain('<p>Some <strong>bold</strong> and <a href="https://opencode.ai/docs">docs</a>.</p>')
  expect(copied.html).toContain("<li>one</li>")
  expect(copied.html).toMatch(/<pre><code>(<span>[^<]*<\/span>)+<\/code><\/pre>/)
  expect(copied.html).not.toMatch(/style=|class=|<button|<svg/)
})

story("keeps the browser copy for selections that leave the Markdown", async ({ page }) => {
  await page.evaluate(async (fixture) => {
    const { mountMarkdown } = await import(fixture)
    await mountMarkdown({ text: "Some **bold** text" })
  }, fixture)
  await expect(page.getByTestId("markdown-fixture").locator('[data-component="markdown"]')).toHaveAttribute(
    "data-markdown-ready",
    "",
  )

  const copied = await copySelection(page, "harness")

  expect(copied.html).toBe("")
  expect(copied.text).toBe("")
})
