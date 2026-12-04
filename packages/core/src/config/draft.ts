export * as ConfigDraft from "./draft.js"

import path from "path"
import { applyEdits, findNodeAtLocation, getNodeValue, modify, parseTree } from "jsonc-parser"
import type { Document, Entry, Patch } from "@opencode/schema/config"
import { ConfigDiscovery } from "./discovery.js"

/** A local value the writer has not confirmed on disk yet. */
export interface Pending {
  readonly raw: string
  readonly parsed: string
  readonly document: Document
  /** Compared when a write settles so a superseded value never clears its successor. */
  readonly generation: number
  readonly status: "writing" | "failed"
}

/** What reading one config file produced, kept so a load can hand every reader one consistent snapshot. */
export interface Loaded {
  readonly raw?: string
  readonly parsed?: string
  readonly document?: Document
  readonly unreadable?: boolean
}

const format = { formattingOptions: { tabSize: 2, insertSpaces: true } } as const

/**
 * Adds the trailing newline every write produces, so the cached text matches what the file will hold. Empty text stays
 * empty: it is still a malformed document, and treating it as `{}` would silently accept a broken file.
 */
export function normalize(text: string) {
  if (!text || text.endsWith("\n")) return text
  return `${text}\n`
}

/** The global file an update writes: the highest-priority one this process knows about, else `opencode.jsonc`. */
export function target(input: {
  readonly present: ReadonlySet<string>
  readonly pending: ReadonlyMap<string, unknown>
  readonly directory: string
}) {
  const known = new Set([...input.present, ...input.pending.keys()])
  return (
    ConfigDiscovery.names
      .map((name) => path.join(input.directory, name))
      .filter((file) => known.has(file))
      .at(-1) ?? path.join(input.directory, "opencode.jsonc")
  )
}

/** Whether this path is one of the global config files, in either spelling. */
export function isGlobalFile(file: string, directory: string) {
  return path.dirname(file) === directory && ConfigDiscovery.names.includes(path.basename(file))
}

/**
 * Applies a supported-field patch to JSONC text, keeping comments and layout. The raw and substituted copies of a file
 * take the same edits because they only differ inside values the patch addresses by path.
 */
export function patch(text: string, input: Patch) {
  let result =
    input.shell === undefined ? text : applyEdits(text, modify(text, ["shell"], input.shell ?? undefined, format))
  for (const model of input.models ?? []) {
    const location = ["providers", model.providerID, "models", model.modelID]
    // `undefined` removes the key, so an enabled model falls back to the catalog default again. jsonc-parser throws
    // when the path does not exist, which is the normal case for a model that was never disabled.
    const removes = !model.disabled && hasKey(result, [...location, "disabled"])
    if (model.disabled || removes)
      result = applyEdits(result, modify(result, [...location, "disabled"], model.disabled ? true : undefined, format))
    if (model.disabled) continue
    // Removing the last key leaves `{}` behind, and an empty provider entry would re-enable a provider that was only
    // present to hold a disabled model. Prune the empty containers it leaves.
    result = pruneEmpty(result, location)
  }
  return result
}

/**
 * Rebuilds the global segment of a freshly loaded entry list from the values this process still owns, so a write that
 * has not landed keeps winning and a file that cannot be read keeps its last known document. A file the load did not
 * produce is inserted in name order, never appended.
 */
export function merge(input: {
  readonly entries: readonly Entry[]
  readonly previous: readonly Entry[]
  readonly pending: ReadonlyMap<string, Pending>
  readonly unreadable: ReadonlySet<string>
  readonly directory: string
}): Entry[] {
  const marker = input.entries.findIndex((entry) => entry.type === "directory" && entry.path === input.directory)
  if (marker === -1) return [...input.entries]
  const global = (entry: Entry): entry is Document =>
    entry.type === "document" && entry.path !== undefined && isGlobalFile(entry.path, input.directory)
  const documents = new Map<string, Document>()
  for (const entry of input.entries.slice(0, marker)) {
    if (!global(entry)) continue
    const file = entry.path
    if (file === undefined || input.pending.has(file) || input.unreadable.has(file)) continue
    documents.set(file, entry)
  }
  for (const [file, pending] of input.pending) {
    if (isGlobalFile(file, input.directory)) documents.set(file, pending.document)
  }
  // An unreadable file tells us nothing about its current contents, so its last known document stays authoritative.
  for (const file of input.unreadable) {
    if (input.pending.has(file) || !isGlobalFile(file, input.directory)) continue
    const previous = input.previous.find((entry): entry is Document => global(entry) && entry.path === file)
    if (previous) documents.set(file, previous)
  }
  const ordered = ConfigDiscovery.names
    .map((name) => documents.get(path.join(input.directory, name)))
    .filter((document): document is Document => document !== undefined)
  return [
    ...input.entries.slice(0, marker).filter((entry) => !global(entry)),
    ...ordered,
    ...input.entries.slice(marker),
  ]
}

/**
 * Removes the empty `model`, `models` and provider entries that removing a model's `disabled` flag leaves behind,
 * keeping the user's comments and layout. An empty provider entry still counts as configured and would enable a
 * provider the user only added to hold a disabled model.
 */
function pruneEmpty(text: string, path: readonly string[]) {
  let result = text
  // Deepest first: the model, then its `models` map, then the provider entry and the map that held it.
  for (let depth = path.length; depth >= 1; depth--) {
    const entry = path.slice(0, depth)
    const node = findNodeAtLocation(parseTree(result)!, [...entry])
    if (!node) continue
    const value = getNodeValue(node)
    if (typeof value !== "object" || value === null || Object.keys(value).length > 0) continue
    result = applyEdits(result, modify(result, [...entry], undefined, format))
  }
  return result
}

/** Whether a key exists. `modify` throws when asked to delete a path the document does not have. */
function hasKey(text: string, path: readonly string[]) {
  return findNodeAtLocation(parseTree(text)!, [...path]) !== undefined
}
