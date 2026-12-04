import path from "path"
import { describe, expect, test } from "bun:test"
import { AbsolutePath } from "@opencode/core/schema"
import { Directory, Document, Info } from "@opencode/schema/config"
import { ConfigDraft } from "@opencode/core/config/draft"

const directory = AbsolutePath.make(path.join(path.sep === "\\" ? "C:\\workspace" : "/workspace", "global"))
const at = (name: string) => AbsolutePath.make(path.join(directory, name))

function document(name: string, shell: string) {
  return new Document({ type: "document", path: at(name), info: new Info({ shell }) })
}

function pending(name: string, shell: string, status: "writing" | "failed" = "writing") {
  return {
    raw: `{"shell":"${shell}"}`,
    parsed: `{"shell":"${shell}"}`,
    document: document(name, shell),
    generation: 1,
    status,
  }
}

/** The global segment a load produces, terminated by the Directory marker the loader always emits. */
function loaded(documents: Document[]) {
  return [...documents, new Directory({ type: "directory", path: directory })]
}

function shells(entries: readonly { type: string; info?: Info }[]) {
  return entries.flatMap((entry) => (entry.type === "document" && entry.info?.shell ? [entry.info.shell] : []))
}

describe("ConfigDraft.merge", () => {
  test("keeps a pending value over the contents a load read from disk", () => {
    const merged = ConfigDraft.merge({
      entries: loaded([document("opencode.jsonc", "bash")]),
      previous: [],
      pending: new Map([[at("opencode.jsonc"), pending("opencode.jsonc", "zsh")]]),
      unreadable: new Set(),
      directory,
    })
    // The file still says bash; the local value wins until the write lands.
    expect(shells(merged)).toEqual(["zsh"])
  })

  test("keeps a failed value over a load that read a different file", () => {
    const merged = ConfigDraft.merge({
      entries: loaded([document("opencode.jsonc", "fish")]),
      previous: [],
      pending: new Map([[at("opencode.jsonc"), pending("opencode.jsonc", "zsh", "failed")]]),
      unreadable: new Set(),
      directory,
    })
    // A failed write is still the user's value: the external edit is ignored, not merged.
    expect(shells(merged)).toEqual(["zsh"])
  })

  test("keeps the last known document for a file that cannot be read", () => {
    const merged = ConfigDraft.merge({
      entries: loaded([]),
      previous: loaded([document("opencode.jsonc", "bash")]),
      pending: new Map(),
      unreadable: new Set([at("opencode.jsonc")]),
      directory,
    })
    // The read failed, so the previous document stays instead of the layer disappearing.
    expect(shells(merged)).toEqual(["bash"])
  })

  test("inserts a new local document at its name position instead of appending", () => {
    const merged = ConfigDraft.merge({
      entries: loaded([document("opencode.jsonc", "bash")]),
      previous: [],
      pending: new Map([[at("opencode.json"), pending("opencode.json", "zsh")]]),
      unreadable: new Set(),
      directory,
    })
    // `opencode.json` ranks below `opencode.jsonc`, so it belongs before it, not at the end of the list.
    expect(merged.filter((entry) => entry.type === "document").map((entry) => entry.path)).toEqual([
      at("opencode.json"),
      at("opencode.jsonc"),
    ])
  })

  test("leaves entries outside the global directory alone", () => {
    const project = new Document({
      type: "document",
      path: AbsolutePath.make(path.join(path.dirname(directory), "opencode.json")),
      info: new Info({ shell: "/bin/project" }),
    })
    const merged = ConfigDraft.merge({
      entries: [project, ...loaded([document("opencode.jsonc", "bash")])],
      previous: [],
      pending: new Map(),
      unreadable: new Set(),
      directory,
    })
    expect(shells(merged)).toEqual(["/bin/project", "bash"])
  })
})
