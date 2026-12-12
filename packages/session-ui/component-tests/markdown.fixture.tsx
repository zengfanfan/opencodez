import { createSignal, Show } from "solid-js"
import { render } from "solid-js/web"
import { DialogProvider } from "@opencode/ui/context/dialog"
import { I18nProvider, useI18n } from "@opencode/ui/context/i18n"
import { Markdown } from "../src/components/markdown"
import { AssistantTextContent, CurrentUserMessageDisplay } from "../src/message/message-content"
import { CurrentSessionProviders } from "../src/storybook/current-session-story"
import { CURRENT_SESSION_ID, STORY_MODEL, STORY_TIME } from "../src/storybook/current-session-fixtures"
import { preloadMarkdown } from "../src/components/markdown-cache"
import {
  MarkdownProvider,
  type MarkdownLocalFileExists,
  type MarkdownLocalFileMenu,
  type OpenMarkdownLocalFile,
} from "../src/context/markdown"
import { OpenCode } from "@opencode/client/promise"
import { readLocalImage } from "../../app/src/runtime/server/image"

export {
  getCachedMarkdown,
  getReadyMarkdown,
  renderCachedMarkdown,
  sanitizeMarkdown,
  touchCachedMarkdown,
} from "../src/components/markdown-cache"

export { renderMermaidSvg } from "../src/components/markdown-mermaid"

export { MarkdownWorkerDisposedError } from "../src/components/markdown-worker"

export { preloadMarkdown }

// Inline code naming one of these is a file link; any other path stays plain code.
const existingFiles = new Set(["src/file.ts", "new/file.ts"])

export async function mountMarkdown(options: {
  text: string
  streaming?: boolean
  cached?: boolean
  images?: boolean
  synchronousFiles?: boolean
  localFileExists?: MarkdownLocalFileExists
  openLocalFile?: OpenMarkdownLocalFile
  localFileMenu?: MarkdownLocalFileMenu
  disableLocalFileMenu?: boolean
  sessionTitles?: Record<string, string>
  userText?: string
  foldUserText?: boolean
  assistantReply?: boolean
}) {
  if (options.cached) await preloadMarkdown(options.text, "markdown-test")
  const host = document.createElement("div")
  host.dataset.testid = "markdown-fixture"
  document.body.appendChild(host)
  render(() => {
    const api = OpenCode.make({
      baseUrl: location.origin,
      headers: { Authorization: `Basic ${btoa("opencode:fixture")}` },
    })

    const [text, setText] = createSignal(options.text)
    const [streaming, setStreaming] = createSignal(options.streaming ?? false)
    const [visible, setVisible] = createSignal(true)
    const [userExpanded, setUserExpanded] = createSignal(false)
    const [german, setGerman] = createSignal(false)
    const english = useI18n()

    const body = () => (
      <Show when={visible()}>
        <Show
          when={options.assistantReply}
          fallback={
            <Markdown
              text={text()}
              streaming={streaming()}
              cacheKey={options.cached ? "markdown-test" : undefined}
              deferUntilReady
            />
          }
        >
          <CurrentSessionProviders
            document={{ sessionID: CURRENT_SESSION_ID, messages: [], status: { type: "idle" }, diffs: [] }}
          >
            <AssistantTextContent
              id="msg_assistant_markdown"
              text={text()}
              showCopy
              message={{
                id: "msg_assistant_markdown",
                type: "assistant",
                agent: "build",
                model: STORY_MODEL,
                content: [{ type: "text", text: text() }],
                time: { created: STORY_TIME, completed: streaming() ? undefined : STORY_TIME },
              }}
            />
          </CurrentSessionProviders>
        </Show>
      </Show>
    )

    return (
      <DialogProvider>
        <textarea aria-label="Markdown text" value={text()} onInput={(event) => setText(event.currentTarget.value)} />
        <input
          aria-label="Streaming"
          type="checkbox"
          checked={streaming()}
          onChange={(event) => setStreaming(event.currentTarget.checked)}
        />
        <input
          aria-label="German"
          type="checkbox"
          checked={german()}
          onChange={(event) => setGerman(event.currentTarget.checked)}
        />
        <button onClick={() => setVisible((value) => !value)}>Toggle Markdown</button>
        <I18nProvider
          value={{
            locale: () => (german() ? "de" : "en"),
            t: (key, params) => (german() && key === "ui.message.copy" ? "Kopieren" : english.t(key, params)),
            plural: english.plural,
            pluralForm: english.pluralForm,
          }}
        >
          <MarkdownProvider
            readImage={(path, signal) =>
              options.images ? readLocalImage(api, "C:/project", path, signal) : Promise.resolve(undefined)
            }
            localFileExists={(path) =>
              options.localFileExists?.(path) ??
              (options.synchronousFiles ? existingFiles.has(path) : Promise.resolve(existingFiles.has(path)))
            }
            openLocalFile={options.openLocalFile}
            localFileMenu={options.localFileMenu}
            sessionTitle={(id) => options.sessionTitles?.[id]}
          >
            {options.disableLocalFileMenu ? (
              <MarkdownProvider localFileMenu={false}>{body()}</MarkdownProvider>
            ) : (
              body()
            )}
            <Show when={options.userText}>
              {(text) => (
                <CurrentSessionProviders
                  document={{ sessionID: CURRENT_SESSION_ID, messages: [], status: { type: "idle" }, diffs: [] }}
                >
                  <CurrentUserMessageDisplay
                    sessionID={CURRENT_SESSION_ID}
                    text={text()}
                    agent="build"
                    model={STORY_MODEL}
                    showAgent={false}
                    fold={options.foldUserText}
                    expanded={userExpanded()}
                    onExpandedChange={setUserExpanded}
                    message={{
                      id: "msg_link_tooltip",
                      type: "user",
                      text: text(),
                      time: { created: STORY_TIME },
                      metadata: { agent: "build", model: STORY_MODEL },
                    }}
                  />
                </CurrentSessionProviders>
              )}
            </Show>
          </MarkdownProvider>
        </I18nProvider>
      </DialogProvider>
    )
  }, host)

  // Capture before Promise callbacks run: eventual assertions cannot catch a flash on insertion.
  return Array.from(host.querySelectorAll<HTMLElement>(":not(pre) > code"), (node) => ({
    text: node.textContent,
    kind: node.dataset.inlineCodeKind ?? null,
  }))
}
