import { Show } from "solid-js"
import { ActivityRing } from "@opencode/ui/activity-ring"
import { Icon } from "@opencode/ui/icon"
import { IconButton } from "@opencode/ui/icon-button"
import { Menu } from "@opencode/ui/menu"
import { displayName } from "@opencode/ui/project-avatar"
import { Tooltip } from "@opencode/ui/tooltip"
import { useLanguage } from "@/runtime/i18n/language"
import { useServers } from "@/runtime/server/registry"
import { SessionTabAvatarView } from "@/shell/layout/session-tab-avatar"
import type { CozySession } from "./cozy-model"
import type { SessionInbox } from "./inbox-model"
import { SessionMenuItems } from "./session-menu-items"
import { sessionTabTitle } from "./tab-title"
import "./cozy-session-row.css"

export function CozySessionRow(props: {
  session: CozySession
  inbox: SessionInbox
  showAvatar?: boolean
  onPin: () => void
  onUnpin: () => void
  /** An archived row: inert (no open, no pin), struck through, and offering delete on hover. */
  archived?: boolean
  onDelete?: () => void
}) {
  const language = useLanguage()
  const servers = useServers()

  // Read the live entry, not the snapshot the row was built with: a status change must not replace the row object.
  const entry = () => props.inbox.byKey().get(props.session.key) ?? props.session.entry
  const project = () => entry().ctx.projects.forSession(entry().session)
  const title = () => sessionTabTitle(entry().session.title, language.t("session.tab.session"))
  const branch = () => props.inbox.branch(entry())

  const hasTrailing = () =>
    !props.archived && (!!servers.tag(entry().conn) || props.inbox.inWorktree(entry()) || !!branch())

  const statusLabel = () =>
    entry().status === "ready" ? undefined : language.t(`sidebar.inbox.status.${entry().status}`)

  const age = () => {
    const seconds = Math.max(0, Math.floor((Date.now() - entry().session.time.updated) / 1000))

    if (seconds < 60) return language.plural("sidebar.inbox.elapsed.seconds", seconds)

    if (seconds < 3600) return language.plural("sidebar.inbox.elapsed.minutes", Math.floor(seconds / 60))

    if (seconds < 86_400) return language.plural("sidebar.inbox.elapsed.hours", Math.floor(seconds / 3600))

    return language.plural("sidebar.inbox.elapsed.days", Math.floor(seconds / 86_400))
  }

  const info = () => (
    <div class="flex max-w-[320px] flex-col gap-1">
      <span class="font-medium">{title()}</span>
      <span class="text-v2-text-text-muted">
        {displayName(project() ?? { worktree: entry().session.location.directory })}
      </span>
      <span dir="auto" class="font-mono text-12-regular text-v2-text-text-faint">
        {entry().session.location.directory}
      </span>
      <Show when={branch()}>{(value) => <span>{value()}</span>}</Show>
      <span class="text-v2-text-text-muted">
        {statusLabel() ? `${statusLabel()} · ` : ""}
        {age()}
      </span>
    </div>
  )

  return (
    <Menu.Context modal={false}>
      <div
        class="group/session relative flex h-7 min-w-0 items-center rounded-[6px] text-v2-text-text-muted hover:bg-v2-overlay-simple-overlay-hover data-[state=active]:bg-v2-overlay-simple-overlay-pressed data-[state=active]:text-v2-text-text-base"
        data-slot="sidebar-cozy-row"
        data-kind="session"
        data-state={props.inbox.selected(entry()) ? "active" : undefined}
      >
        <Tooltip
          placement="right-start"
          gutter={12}
          class="flex h-7 min-w-0 flex-1"
          value={info()}
          appearance="large"
          pressKeepsTip
        >
          <Menu.Context.Trigger
            as="button"
            type="button"
            aria-current={props.inbox.selected(entry()) ? "page" : undefined}
            data-slot="sidebar-cozy-item"
            data-status={entry().status}
            data-archived={props.archived ? "" : undefined}
            class="flex h-full w-full min-w-0 items-center gap-1.5 rounded-[6px] bg-transparent ps-1.5 pe-0.5 text-start text-[13px] leading-[var(--line-height-compact)] focus-visible:outline-none"
            onClick={() => {
              // Archived sessions stay closed: they hold no live work to resume.
              if (props.archived) return
              props.inbox.open(entry())
            }}
          >
            <Show when={props.showAvatar ?? true}>
              <span class="flex size-4 shrink-0 items-center justify-center">
                <SessionTabAvatarView
                  project={project()}
                  directory={entry().session.location.directory}
                  unread={false}
                />
              </span>
            </Show>
            <span
              dir="auto"
              class="min-w-0 flex-1 truncate font-medium tracking-[-0.04px] pe-1"
              classList={{
                // Reserve the hover pin's column so a title that reaches the edge never sits under it.
                "pe-[18px]": !hasTrailing(),
                // A strike reads as "no longer live"; the muted color keeps it calmer than a live title.
                "text-v2-text-text-muted line-through": !!props.archived,
              }}
            >
              {title()}
            </span>
            <span
              data-cozy-trailing
              class="flex items-center gap-1.5 group-hover/session:[&>*:last-child]:opacity-0"
            >
              <Show when={servers.tag(entry().conn)}>
                {(name) => (
                  <Tooltip placement="right" value={name()} class="flex size-4 shrink-0">
                    <Icon name="server" aria-label={name()} class="text-v2-icon-icon-muted" />
                  </Tooltip>
                )}
              </Show>
              <Show when={props.inbox.inWorktree(entry())}>
                <Tooltip placement="right" value={entry().session.location.directory} class="flex size-4 shrink-0">
                  <Icon name="outline-worktree" class="text-v2-icon-icon-muted" />
                </Tooltip>
              </Show>
              <Show when={branch()}>
                {(name) => (
                  <Tooltip placement="right" value={name()} class="flex size-4 shrink-0">
                    <Icon name="branch" class="text-v2-icon-icon-muted" />
                  </Tooltip>
                )}
              </Show>
            </span>
          </Menu.Context.Trigger>
        </Tooltip>
        <Show when={!props.archived && entry().status !== "ready"}>
          <span
            data-cozy-status
            aria-hidden="true"
            class="pointer-events-none absolute end-0.5 top-1/2 z-10 flex size-4 -translate-y-1/2 items-center justify-center group-hover/session:opacity-0"
          >
            <Show
              when={entry().status === "working"}
              fallback={
                <span
                  class="size-[7px] rounded-full"
                  classList={{
                    "bg-v2-state-fg-warning": entry().status === "approval" || entry().status === "input",
                    "bg-v2-state-fg-danger": entry().status === "failed",
                    "bg-v2-background-bg-accent": entry().status === "done",
                  }}
                />
              }
            >
              <ActivityRing class="text-v2-icon-icon-muted" />
            </Show>
          </span>
        </Show>
        <Show
          when={props.archived}
          fallback={
            <span
              data-cozy-pin
              class="pointer-events-none absolute end-0.5 top-0 z-10 flex h-7 w-4 items-center justify-center group-hover/session:pointer-events-auto focus-within:pointer-events-auto"
            >
              <IconButton
                icon={<Icon name={props.session.pinned ? "pin-off" : "pin"} />}
                variant="ghost-muted"
                size="small"
                aria-label={language.t(props.session.pinned ? "sidebar.recent.unpin" : "sidebar.recent.pin")}
                class="opacity-0 transition-opacity group-hover/session:opacity-100 focus-visible:opacity-100"
                onClick={(event) => {
                  event.stopPropagation()

                  if (props.session.pinned) props.onUnpin()
                  else props.onPin()
                }}
              />
            </span>
          }
        >
          <span
            data-cozy-archived-delete
            class="pointer-events-none absolute end-0.5 top-0 z-10 flex h-7 w-4 items-center justify-center group-hover/session:pointer-events-auto focus-within:pointer-events-auto"
          >
            <IconButton
              icon={<Icon name="trash" />}
              variant="ghost-muted"
              size="small"
              aria-label={language.t("common.delete")}
              class="opacity-0 transition-opacity group-hover/session:opacity-100 focus-visible:opacity-100"
              onClick={(event) => {
                event.stopPropagation()
                props.onDelete?.()
              }}
            />
          </span>
        </Show>
      </div>
      <Menu.Context.Portal>
        <Menu.Context.Content>
          <SessionMenuItems
            inbox={props.inbox}
            entry={entry()}
            pinned={props.session.pinned}
            onPin={props.onPin}
            onUnpin={props.onUnpin}
            archivedOnly={props.archived}
          />
        </Menu.Context.Content>
      </Menu.Context.Portal>
    </Menu.Context>
  )
}
