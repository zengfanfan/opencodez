import { expect, test } from "bun:test"
import { createModelHeaderFade } from "./select-dialog-headers"

test("measures a subset of headers while fading and switching the sticky group in either direction", () => {
  const viewport = document.createElement("div")
  let reads = 0
  let scrollTop = 1_574

  const headers = Array.from({ length: 32 }, (_, index) => {
    const header = document.createElement("div")
    header.dataset.slot = "search-list-header"
    const label = document.createElement("span")
    label.dataset.slot = "model-dialog-header-label"
    header.append(label)
    viewport.append(header, document.createElement("button"))
    Object.defineProperty(label, "offsetHeight", { value: 18 })
    header.getBoundingClientRect = () => {
      reads++

      return new DOMRect(0, Math.max(0, index * 100 - scrollTop), 320, 36)
    }

    return { header, label }
  })

  const fade = createModelHeaderFade(viewport)
  const stuck = () => [...viewport.querySelectorAll("[data-stuck]")]

  fade.update()
  expect(stuck()).toEqual([headers[15].header])
  expect(headers[15].label.style.opacity).toBe("0.5")
  expect(reads).toBeLessThanOrEqual(7)

  scrollTop = 1_601
  fade.update()
  expect(stuck()).toEqual([headers[16].header])
  expect(headers[15].label.style.opacity).toBe("")
  expect(headers[16].label.style.opacity).toBe("1")

  scrollTop = 1_574
  fade.update()
  expect(stuck()).toEqual([headers[15].header])
  expect(headers[15].label.style.opacity).toBe("0.5")
  expect(headers[16].label.style.opacity).toBe("")

  fade.reset()
  expect(stuck()).toEqual([])
})
