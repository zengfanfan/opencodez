import { expect, test } from "bun:test"
import { displayVersion, releaseVersion } from "../src/opencodez.js"

test("stable Windows versions preserve public labels and numeric upgrade order", () => {
  const tags = ["v2.3.2z1", "v2.3.2z9", "v2.3.2z10", "v2.3.3z1", "v2.4.0z1", "v2.4.655z35"]
  const versions = tags.map(releaseVersion)
  expect(versions).toEqual(["2.3.201", "2.3.209", "2.3.210", "2.3.301", "2.4.1", "2.4.65535"])
  expect(versions.map(displayVersion)).toEqual(tags)
})

test.each(["v2.3.2z0", "v2.3.2z01", "v2.3.2z100", "v2.3.655z36", "v65536.0.0z1", "v2.3.2-z1", "v2.03.2z1"])(
  "reject ambiguous or out-of-range release %s",
  (tag) => expect(() => releaseVersion(tag)).toThrow(),
)
