import { expect, test } from "bun:test"
import { composerEmphasisShortcut, isComposerEmphasisEvent } from "./emphasis"

test("leaves composition and other modifier chords alone", () => {
  expect(composerEmphasisShortcut(new KeyboardEvent("keydown", { key: "b", ctrlKey: true }))).toBe("**")
  expect(composerEmphasisShortcut(new KeyboardEvent("keydown", { key: "i", metaKey: true }))).toBe("*")
  expect(
    composerEmphasisShortcut(new KeyboardEvent("keydown", { key: "b", ctrlKey: true, isComposing: true })),
  ).toBeUndefined()
  expect(
    composerEmphasisShortcut(new KeyboardEvent("keydown", { key: "i", ctrlKey: true, altKey: true })),
  ).toBeUndefined()
})

test("gives emphasis shortcuts priority only in the editable Markdown composer", () => {
  const editor = document.createElement("div")
  const child = document.createElement("span")
  editor.append(child)
  editor.dataset.component = "composer-editor"
  editor.dataset.markdownFormat = ""
  editor.contentEditable = "true"
  const matches = () => {
    const event = new KeyboardEvent("keydown", { key: "b", ctrlKey: true, bubbles: true })
    let result = false
    child.addEventListener("keydown", (event) => (result = isComposerEmphasisEvent(event)), { once: true })
    child.dispatchEvent(event)
    return result
  }

  expect(matches()).toBe(true)
  delete editor.dataset.markdownFormat
  expect(matches()).toBe(false)
  editor.dataset.markdownFormat = ""
  editor.contentEditable = "false"
  expect(matches()).toBe(false)
  editor.contentEditable = "true"
  child.remove()
  expect(matches()).toBe(false)
})
