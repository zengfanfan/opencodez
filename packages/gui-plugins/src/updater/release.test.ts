import { expect, test } from "bun:test"
import { updateLabel, verifyRelease } from "./release"

test.each([
  ["prod", "v2.3.2z10"],
  ["beta", "2.3.210"],
  ["dev", "2.3.210"],
])("update prompts show the %s release label", (channel, label) => {
  expect(updateLabel(channel, "2.3.210")).toBe(label)
})

test("a production download must belong to the tag for its internal version", () => {
  const release = { version: "2.3.210", tag: "v2.3.2z10", files: [{ url: "opencodez-desktop-win-x64.exe" }] }
  expect(() => verifyRelease(release)).not.toThrow()
  for (const files of [undefined, [], [{ url: "opencode-desktop-win-x64.exe" }], [...release.files, ...release.files]]) {
    expect(() => verifyRelease({ ...release, files })).toThrow()
  }
  for (const tag of [undefined, "v2.3.210", "v2.3.2z9", "v2.3.2z10-beta"]) {
    const invalid = { ...release, tag }
    expect(() => verifyRelease(invalid)).toThrow("Invalid OpenCodeZ release")
  }
})
