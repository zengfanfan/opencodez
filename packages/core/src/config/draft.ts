export * as ConfigDraft from "./draft.js"

import path from "path"
import { applyEdits, findNodeAtLocation, getNodeValue, modify, parseTree, type ParseError } from "jsonc-parser"
import type { Document, Entry, Patch } from "@opencode/schema/config"
import { sameDirectory } from "@opencode/util/path"
import { ConfigDiscovery } from "./discovery.js"

/** A local value the writer has not confirmed on disk yet. */
export interface Pending {
  readonly raw: string
  readonly parsed: string
  readonly document: Document
  /** Compared when a write settles so a superseded value never clears its successor. */
  readonly generation: number
  readonly status: "writing" | "failed"
  readonly pluginsChanged?: true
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
  readonly project?: string
}) {
  const known = new Set([...input.present, ...input.pending.keys()])
  const directories = input.project ? [input.project, path.join(input.project, ".opencode")] : [input.directory]
  return (
    directories
      .flatMap((directory) => ConfigDiscovery.names.map((name) => path.join(directory, name)))
      .findLast((file) => known.has(file)) ?? path.join(directories[directories.length - 1]!, "opencode.jsonc")
  )
}

/** Whether this path is one of the global config files, in either spelling. */
export function isGlobalFile(file: string, directory: string) {
  return sameDirectory(path.dirname(file), directory) && ConfigDiscovery.names.includes(path.basename(file))
}

/**
 * Applies a supported-field patch to JSONC text, keeping comments and layout. The raw and substituted copies of a file
 * take the same edits because they only differ inside values the patch addresses by path.
 */
export function patch(text: string, input: Patch) {
  if (input.plugin?.projectID !== undefined) return patchPlugin(text, input.plugin)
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
  return input.plugin ? patchPlugin(result, input.plugin) : result
}

function patchPlugin(text: string, input: NonNullable<Patch["plugin"]>) {
  const errors: ParseError[] = []
  const root = parseTree(text, errors, { allowTrailingComma: true })
  if (!root || errors.length > 0) throw new Error("Invalid configuration document")
  const node = findNodeAtLocation(root, ["plugins"])
  if (node && node.type !== "array") throw new Error("The plugins field must be an array")
  const plugins: readonly unknown[] = node ? getNodeValue(node) : []
  const entry = `-${input.id}`
  // Convert earlier private switch records together so the official client can read the entire array.
  const switches = new Map<string, boolean>()
  const declarations = plugins.filter((plugin) => {
    if (!plugin || typeof plugin !== "object" || !("toggle" in plugin)) return true
    const value = plugin.toggle
    if (!value || typeof value !== "object" || !("id" in value) || !("enabled" in value)) return true
    if (typeof value.id !== "string" || typeof value.enabled !== "boolean") return true
    switches.set(value.id, value.enabled)
    return false
  })
  if (switches.size) {
    switches.set(input.id, input.enabled)
    const retained = declarations.filter(
      (item) => typeof item !== "string" || !item.startsWith("-") || !switches.has(item.slice(1)),
    )
    for (const [id, enabled] of switches) if (!enabled) retained.push(`-${id}`)
    return applyEdits(text, modify(text, ["plugins"], retained, format))
  }
  if (!input.enabled) {
    if (plugins.includes(entry)) return text
    return applyEdits(
      text,
      node
        ? modify(text, ["plugins", plugins.length], entry, { ...format, isArrayInsertion: true })
        : modify(text, ["plugins"], [entry], format),
    )
  }
  // A single rewrite handles duplicate entries and a last item in a one-line JSONC array.
  return plugins.includes(entry)
    ? applyEdits(
        text,
        modify(
          text,
          ["plugins"],
          plugins.filter((plugin) => plugin !== entry),
          format,
        ),
      )
    : text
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
  readonly project?: string
}): Entry[] {
  const global = mergeDirectory(input)
  if (!input.project || sameDirectory(input.project, input.directory)) return global
  const directory = path.join(input.project, ".opencode")
  const project = mergeDirectory({ ...input, entries: global, directory })
  // Root opencode.json[c] sit in the direct-file segment, separate from its .opencode directory.
  const files = [...input.pending.keys(), ...input.unreadable].filter((file) => isGlobalFile(file, input.project!))
  for (const file of new Set(files)) {
    const updated =
      input.pending.get(file)?.document ??
      input.previous.find((entry) => entry.type === "document" && entry.path === file)
    if (!updated) continue
    const existing = project.findIndex((entry) => entry.type === "document" && entry.path === file)
    if (existing !== -1) project[existing] = updated
    else {
      const marker = project.findIndex((entry) => entry.type === "directory" && sameDirectory(entry.path, directory))
      if (marker !== -1) project.splice(marker, 0, updated)
    }
  }
  return project
}

function mergeDirectory(input: {
  readonly entries: readonly Entry[]
  readonly previous: readonly Entry[]
  readonly pending: ReadonlyMap<string, Pending>
  readonly unreadable: ReadonlySet<string>
  readonly directory: string
}): Entry[] {
  const marker = input.entries.findIndex(
    (entry) => entry.type === "directory" && sameDirectory(entry.path, input.directory),
  )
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
