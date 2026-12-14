import { expect, test } from "bun:test"
import { selectionMetadata } from "@/composer/submit"
import { editedPromptInput } from "./edited-prompt"

test("editing a sent prompt preserves hidden notes and updates surviving mentions", async () => {
  const edited = await editedPromptInput(
    "ses_1",
    "/project",
    {
      text: "@build @plan\nReview note",
      agents: [
        { name: "build", mention: { text: "@build", start: 0, end: 6 } },
        { name: "plan", mention: { text: "@plan", start: 7, end: 12 } },
      ],
      metadata: { comments: [], displayText: "@build @plan" },
    },
    "@build @plan",
    [],
    "ask @plan",
  )

  expect(edited.text).toBe("ask @plan\nReview note")
  expect(edited.metadata.displayText).toBe("ask @plan")
  expect(edited.agents).toEqual([{ name: "plan", mention: { text: "@plan", start: 4, end: 9 } }])
})

test("default thinking effort sends no explicit variant", () => {
  expect(selectionMetadata({ agent: "plan", model: { providerID: "p", modelID: "new" } })).toStrictEqual({
    agent: "plan",
    model: { providerID: "p", modelID: "new" },
  })
})
