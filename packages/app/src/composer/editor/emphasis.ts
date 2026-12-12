import { getEditorSelection, setEditorSelection } from "./dom"

type Marker = "*" | "**"

export function composerEmphasisShortcut(event: KeyboardEvent): Marker | undefined {
  if (event.isComposing || event.keyCode === 229) return
  return emphasisKey(event)
}

export function isComposerEmphasisEvent(event: KeyboardEvent) {
  return (
    !!emphasisKey(event) &&
    event.target instanceof HTMLElement &&
    !!event.target.closest('[data-component="composer-editor"][data-markdown-format][contenteditable="true"]')
  )
}

function emphasisKey(event: KeyboardEvent): Marker | undefined {
  if (event.ctrlKey === event.metaKey || event.altKey || event.shiftKey) return

  const key = event.key.toLowerCase()
  if (key === "b") return "**"
  if (key === "i") return "*"
}

export function formatComposerEmphasis(editor: HTMLElement, text: string, marker: Marker) {
  const selection = getEditorSelection(editor)
  if (!selection) return false

  const edit = emphasisEdit(text, selection.start, selection.end, marker)
  if (!edit) return false

  // Copy the selected DOM, including non-editable mention pills, into one native undo transaction.
  setEditorSelection(editor, edit.innerStart, edit.innerEnd)
  const body = window.getSelection()?.getRangeAt(0).cloneContents()
  if (!body) return false
  const raw = `${edit.marker}${text.slice(edit.innerStart, edit.innerEnd)}${edit.marker}`
  const html = body.querySelector("*") || raw.includes("\n") ? document.createElement("div") : undefined
  html?.append(edit.marker, body, edit.marker)

  if (edit.from !== edit.innerStart || edit.to !== edit.innerEnd) setEditorSelection(editor, edit.from, edit.to)

  const applied = html
    ? document.execCommand("insertHTML", false, html.innerHTML)
    : raw
      ? document.execCommand("insertText", false, raw)
      : document.execCommand("delete")

  if (!applied) {
    setEditorSelection(editor, selection.start, selection.end)
    return false
  }

  const start = edit.from + edit.marker.length
  setEditorSelection(editor, start, start + edit.innerEnd - edit.innerStart)
  return true
}

function emphasisEdit(text: string, start: number, end: number, marker: Marker) {
  const picked = text.slice(start, end)
  const content = picked.trim()
  // CommonMark emphasis cannot span separate paragraphs.
  if ((picked && !content) || /\n[ \t]*\n/.test(content)) return

  const from = start + picked.length - picked.trimStart().length
  const to = from + content.length
  const size = marker.length
  const left = /\*+$/.exec(text.slice(0, from))?.[0].length ?? 0
  const right = /^\*+/.exec(text.slice(to))?.[0].length ?? 0

  if (left === right && (left === size || left === 3)) {
    return { from: from - size, to: to + size, innerStart: from, innerEnd: to, marker: "" }
  }

  const open = /^\*+/.exec(content)?.[0].length ?? 0
  const close = /\*+$/.exec(content)?.[0].length ?? 0
  if (open === close && (open === size || open === 3) && open + close < content.length) {
    return { from, to, innerStart: from + size, innerEnd: to - size, marker: "" }
  }

  return { from, to, innerStart: from, innerEnd: to, marker }
}
