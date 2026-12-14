import { SessionMessage } from "@opencode/schema/session-message"
import type { ComposerControls } from "@/composer/adapter"
import { applySelection, composerSelection, selectionMetadata } from "@/composer/submit"
import { readPromptPresentation } from "@/composer/comment-note"
import { extractPromptFromMessage } from "@/composer/prompt"
import { isAttachment } from "@/composer/prompt-parts"
import { useLanguage } from "@/runtime/i18n/language"
import { useServerSDK } from "@/runtime/server/client"
import { useData } from "@/runtime/server/current"
import { showToast } from "@/shell/notifications/toast"
import { REVERT_TIMEOUT_MS } from "../revert-machine"
import { editedPromptInput } from "./edited-prompt"

// Only a confirmed inline edit may interrupt or rewind. Never replace the main composer draft.
export function useEditMessage(
  current: () => string | undefined,
  directory: () => string,
  submitted: () => void,
  controls: () => ComposerControls,
) {
  const language = useLanguage()
  const server = useServerSDK()
  const data = useData()

  // Read the live controls for the footer and snapshot them once at Send, before any async work.
  const selected = () => {
    const input = controls()
    if (input.model.loading) return
    const selection = composerSelection(input)
    if (!selection) return

    return {
      selection,
      track: input.model.selection.trackSessionCommit,
      label: {
        agent: selection.agent,
        model: input.model.label?.model ?? input.model.selection.current()?.name ?? selection.model.modelID,
        variant: selection.variant ?? "default",
      },
    }
  }

  const edit = async ({ sessionID, messageID, text }: { sessionID: string; messageID: string; text: string }) => {
    const message = data.session.message.get(sessionID, messageID)
    const choice = selected()

    if (!choice || message?.type !== "user" || current() !== sessionID || !text.trim()) return false
    const display = readPromptPresentation(message.metadata)?.displayText ?? message.text
    const path = directory()

    try {
      // Materialize attachments before staging a revert can release their original blobs.
      const attachments = extractPromptFromMessage(message, { directory: path }).filter(isAttachment)
      const replacement = await editedPromptInput(sessionID, path, message, display, attachments, text)
      const options = { signal: AbortSignal.timeout(REVERT_TIMEOUT_MS) }

      if (current() !== sessionID) return false
      await server.api.session.interrupt({ sessionID }, options)
      await server.api.experimental.session.wait({ sessionID }, options)
      await server.api.session.revert.stage({ sessionID, messageID }, options)
      // The stage response can precede its event. Tell the normal send path about this boundary
      // so it commits the rewind before the model switch, even if the cached model already matches.
      await applySelection(
        {
          id: sessionID,
          api: server.api.session,
          current: () => ({ ...data.session.get(sessionID), revert: { messageID } }),
        },
        choice.selection,
        choice.track,
        async () => {
          await server.api.session.revert.commit({ sessionID }, options)
        },
      )
      await data.session.prompt({
        ...replacement,
        id: SessionMessage.ID.create(),
        delivery: "steer",
        metadata: {
          ...replacement.metadata,
          ...selectionMetadata(choice.selection),
        },
      })
      data.session.acceptSend(sessionID)
      if (current() === sessionID) submitted()
      return true
    } catch {
      showToast({ title: language.t("common.requestFailed") })
      return false
    }
  }

  return { edit, editSelection: () => selected()?.label }
}
