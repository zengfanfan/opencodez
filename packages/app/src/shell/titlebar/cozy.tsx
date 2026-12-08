import { For, Show, createEffect, createMemo, createSignal, onCleanup, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import {
  Accessibility,
  Feedback,
  PointerActivationConstraints,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/dom"
import { RestrictToVerticalAxis } from "@dnd-kit/abstract/modifiers"
import type { Draggable } from "@dnd-kit/abstract"
import { DragDropProvider, PointerSensor, useDroppable } from "@dnd-kit/solid"
import { isSortable, useSortable } from "@dnd-kit/solid/sortable"
import { useDialog } from "@opencode/ui/context/dialog"
import { Loader } from "@opencode/ui/loader"
import { createProjectActions } from "@/home/projects/actions"
import { addProjects } from "@/home/projects/add"
import { useProjectBrowser } from "@/home/projects/browse"
import { arrayMove } from "@/runtime/array-move"
import { useLanguage } from "@/runtime/i18n/language"
import { ServerConnection, useServers } from "@/runtime/server/registry"
import { useGlobal } from "@/runtime/server/runtime"
import { homeProjectDirectories } from "@/shell/layout/helpers"
import { sessionRecency } from "@/session/time"
import { pathKey } from "@/workspaces/path-key"
import { useDirectoryPicker } from "@/workspaces/selection/picker"
import {
  cozyCleanPins,
  cozyDropAllowed,
  cozyMixPins,
  cozyPlacement,
  cozyProjectKey,
  cozyProjectOrder,
  pageSlice,
  reorderCozyPins,
  reorderProjectOrder,
  stableCozyView,
  type CozyDragData,
  type CozyItem,
  type CozyPartition,
  type CozyProject,
  type CozySession,
  type CozyView,
} from "./cozy-model"
import { CozyPager, CozySectionHeader } from "./cozy-group"
import { CozyProjectRow } from "./cozy-project-row"
import { recentRankKeys } from "./cozy-recent-ranks"
import { CozySessionRow } from "./cozy-session-row"
import { createCozyState } from "./cozy-state"
import { DeleteDialog } from "./inbox"
import { createSessionInbox, inboxArchived, type InboxEntry } from "./inbox-model"
import { useSessionPins } from "./session-pins"
import { normalizeCozyOrder, appendKey, unpinProjectAt } from "./session-pins-state"
import { splitRecentSessionKey } from "./recent-sessions-model"

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value, index) => value === b[index])

/** Rows added by Show more, and the group that opens with more than the project lists. */
const PAGE = 10

const RECENT_PAGE = 20

const pageSize = (key: string) => (key === "recent" || key === "archived" ? RECENT_PAGE : PAGE)

type CozyTailData = { group: string; edge: "tail" }

type CozyDropData = CozyDragData | CozyTailData

function isTailData(value: CozyDropData | undefined): value is CozyTailData {
  return !!value && "edge" in value
}

function dragData(source: Draggable | null | undefined) {
  // SAFETY: every `CozySortable` writes this exact shape, and dnd-kit returns its own data unchanged.
  const data = source?.data as CozyDragData | undefined

  return data?.kind === "session" || data?.kind === "project" ? data : undefined
}

const groupName = (value: string | number | null | undefined) => (value == null ? undefined : String(value))

const initialGroup = (source: Draggable) => {
  // SAFETY: sortable sources add these fields; non-sortable sources have neither and are rejected by the caller.
  const sortable = source as Draggable & { initialGroup?: string | number; group?: string | number }

  return groupName(sortable.initialGroup) ?? groupName(sortable.group)
}

function CozySortable(props: {
  id: string
  index: number
  group: string
  type: "session" | "project"
  data: () => CozyDragData
  accept: (source: Draggable) => boolean
  children: JSX.Element
}) {
  const sortable = useSortable<CozyDragData>({
    get id() {
      return props.id
    },
    get index() {
      return props.index
    },
    get group() {
      return props.group
    },
    get type() {
      return props.type
    },
    // A keyed row keeps its children, so read the payload at drag time instead of capturing the first render's.
    get data() {
      return props.data()
    },
    get accept() {
      return props.accept
    },
  })

  return <div ref={sortable.ref}>{props.children}</div>
}

function CozyDropTail(props: { group: string; accept: (source: Draggable) => boolean; children?: JSX.Element }) {
  const droppable = useDroppable<CozyTailData>({
    get id() {
      return `tail:${props.group}`
    },
    get data() {
      return { group: props.group, edge: "tail" } as const
    },
    get accept() {
      return props.accept
    },
  })

  return (
    <div
      ref={droppable.ref}
      data-slot="sidebar-cozy-drop-tail"
      data-group={props.group}
      data-edge="tail"
      class="mx-1 min-h-4 rounded-sm border border-dashed border-v2-border-border-base"
    >
      {props.children}
    </div>
  )
}

function pinKey(item: CozyItem) {
  return item.kind === "project" ? `p:${item.project.key}` : `s:${item.session.key}`
}

export function SidebarCozy() {
  const language = useLanguage()
  const dialog = useDialog()
  const servers = useServers()
  const global = useGlobal()
  const inbox = createSessionInbox({ index: "home", archived: true })
  const sessionPins = useSessionPins()
  const cozyState = createCozyState()
  const actions = createProjectActions()
  const browse = useProjectBrowser()
  const pickDirectory = useDirectoryPicker()

  // The Projects group starts collapsed so Recent leads; expanding it shows every registered project.
  const [viewState, setViewState] = createStore<{
    pinned: boolean
    projects: boolean
    recent: boolean
    archived: boolean
    projectsById: Record<string, boolean>
    limits: Record<string, number>
  }>({ pinned: true, projects: false, recent: true, archived: false, projectsById: {}, limits: {} })

  const [drag, setDrag] = createStore<{ active: boolean; kind?: "session" | "project"; server?: string }>({
    active: false,
  })

  const connections = createMemo(() =>
    servers.visible.flatMap((conn) => {
      const ctx = global.serverCtx(ServerConnection.key(conn))

      return ctx ? [{ conn, ctx }] : []
    }),
  )

  const projects = createMemo(() =>
    connections().flatMap(({ conn, ctx }) => {
      const server = ServerConnection.key(conn)
      const list = ctx.projects.unique().filter((project) => project.time.archived === undefined)

      return cozyProjectOrder(list, cozyState.order(server)).map((project) => ({
        key: cozyProjectKey(server, pathKey(project.worktree)),
        conn,
        server,
        project,
      }))
    }),
  )

  // Match Settings → Projects. Keep the full project inventory for Recent and explicitly pinned projects.
  const visibleProjectKeys = createMemo(() =>
    new Set(
      connections().flatMap(({ conn, ctx }) => {
        const server = ServerConnection.key(conn)
        const used = new Set(ctx.projects.used().map((project) => project.id))

        return ctx.projects.unique().flatMap((project) =>
          used.has(project.id) ? [cozyProjectKey(server, pathKey(project.worktree))] : [],
        )
      }),
    ),
  )

  const resolveProject = (entry: InboxEntry) => {
    const server = entry.server

    const matching = entry.ctx.projects
      .list()
      .filter((project) => project.id === entry.session.projectID && project.time.archived === undefined)

    if (matching.length === 0) return undefined
    const directory = pathKey(entry.session.location.directory)

    const project =
      matching.length === 1
        ? matching[0]
        : (matching.find(
            (candidate) =>
              pathKey(candidate.worktree) === directory ||
              candidate.sandboxes.some((sandbox) => pathKey(sandbox) === directory),
          ) ?? undefined)

    return project ? cozyProjectKey(server, pathKey(project.worktree)) : undefined
  }

  const entries = createMemo(() => inbox.entries().filter((entry) => !inboxArchived(entry)))
  const archivedEntries = createMemo(() => inbox.entries().filter(inboxArchived))
  const recentProjectKeys = createMemo(() => new Set(entries().flatMap((entry) => resolveProject(entry) ?? [])))
  const sessionKey = (entry: InboxEntry) => sessionPins.identity(entry.server, entry.session.id)

  const pinIdentities = createMemo(() =>
    sessionPins.keys().flatMap((key) => {
      const index = key.indexOf("\u0000")

      return index === -1 ? [] : [sessionPins.identity(key.slice(0, index), key.slice(index + 1))]
    }),
  )

  // Pins outside the bounded index still show: load them one by one, and drop a pin whose session is gone.
  const pinnedLoads = new Map<string, unknown>()

  createEffect(() => {
    if (!sessionPins.ready()) return

    for (const key of sessionPins.keys()) {
      const pin = splitRecentSessionKey(key)

      if (!pin) continue
      const ctx = global.serverCtx(ServerConnection.Key.make(pin.server))

      if (!ctx || ctx.sdk.connection.status() !== "connected") continue

      if (ctx.data.session.missing(pin.sessionID)) {
        sessionPins.unpin(pin.server, pin.sessionID)
        continue
      }

      if (ctx.data.session.get(pin.sessionID) || pinnedLoads.get(key) === ctx) continue
      pinnedLoads.set(key, ctx)
      void ctx.data.session.sync(pin.sessionID).catch(() => {
        if (pinnedLoads.get(key) === ctx) pinnedLoads.delete(key)
      })
    }
  })

  const pinnedProjects = createMemo(
    () =>
      new Set(
        sessionPins
          .cozyOrder()
          .filter((key) => key.startsWith("p:"))
          .map((key) => key.slice(2)),
      ),
  )

  const pinnedBase = createMemo(() =>
    cozyMixPins({
      stored: normalizeCozyOrder(sessionPins.cozyOrder(), sessionPins.identity),
      pinnedProjects: pinnedProjects(),
      sessions: pinIdentities(),
    }),
  )

  const pinnedOrder = createMemo(() =>
    pinnedBase().map((key) =>
      key.startsWith("p:")
        ? ({ kind: "project", key: key.slice(2) } as const)
        : ({ kind: "session", key: key.slice(2) } as const),
    ),
  )

  const rankedRecent = createMemo(() => recentRankKeys(sessionPins.recentRanks()), [], { equals: same })

  const view = createMemo<CozyView>((previous) =>
    stableCozyView(
      previous,
      cozyPlacement({
        entries: entries(),
        projects: projects(),
        visibleProjectKeys: visibleProjectKeys(),
        resolveProject,
        sessionKey,
        pinnedSessions: new Set(pinIdentities()),
        pinnedProjects: pinnedProjects(),
        pinnedOrder: pinnedOrder(),
        recentRanks: rankedRecent(),
      }),
    ),
  )

  const recentEntries = createMemo(() => {
    const pinned = new Set(pinIdentities())
    const projectPins = pinnedProjects()

    return entries().flatMap((entry) => {
      const key = sessionKey(entry)

      if (pinned.has(key)) return []
      const project = resolveProject(entry)

      if (!project || projectPins.has(project)) return []

      return [{ key, recency: sessionRecency(entry.session) }]
    })
  })

  // A live creation can arrive before its row. Index hydration alone cannot tell creation from pagination.
  const createdRecent = new Map<string, number>()
  const justUnpinned = new Set<string>()
  const [creationVersion, setCreationVersion] = createSignal(0)
  createEffect(() => {
    for (const { conn, ctx } of connections()) {
      const server = ServerConnection.key(conn)
      onCleanup(
        ctx.data.on("session.created", ({ data, created }) => {
          if (data.parentID) return
          createdRecent.set(sessionPins.identity(server, data.sessionID), created)
          setCreationVersion((version) => version + 1)
        }),
      )
    }
  })

  createEffect(() => {
    if (!sessionPins.ready()) return
    creationVersion()
    const list = recentEntries()

    const created = list.flatMap(({ key }) => {
      const recency = createdRecent.get(key)

      if (recency === undefined) return []
      createdRecent.delete(key)

      return [{ key, recency }]
    })

    sessionPins.syncRecent(
      list,
      created.sort((a, b) => a.recency - b.recency),
      justUnpinned,
    )

    if (justUnpinned.size) for (const { key } of list) justUnpinned.delete(key)
  })

  // The shared store is authoritative. Normalize aliases and drop session slots for pins that no longer exist, but
  // never before the store has hydrated.
  createEffect(() => {
    if (!sessionPins.ready()) return
    const normalized = normalizeCozyOrder(sessionPins.cozyOrder(), sessionPins.identity)
    const cleaned = cozyCleanPins({ ready: true, stored: normalized, sessions: pinIdentities() })

    if (cleaned && !same(cleaned, sessionPins.cozyOrder())) sessionPins.setCozyOrder(cleaned)
  })

  const limit = (key: string) => viewState.limits[key] ?? pageSize(key)
  const page = <T,>(key: string, items: readonly T[]) => pageSlice(items, limit(key), pageSize(key))
  const more = (key: string, total: number) => setViewState("limits", key, Math.min(total, limit(key) + PAGE))
  const less = (key: string) => setViewState("limits", key, Math.max(pageSize(key), limit(key) - PAGE))

  // Rows are keyed by stable strings: a session update rebuilds the view objects, and keying the lists by
  // those objects would remount every row and reset the drag while the pointer is down.
  const pinnedKeys = createMemo(() => view().pinned.map(pinKey))
  const pinnedByKey = createMemo(() => new Map(view().pinned.map((item) => [pinKey(item), item] as const)))

  const recentKeys = createMemo(() => page("recent", view().recent).items.map((session) => session.key))
  const recentByKey = createMemo(() => new Map(view().recent.map((session) => [session.key, session] as const)))

  // Archived rows are read-only: no drag, no drop target, so they only need their page slice.
  const archivedRows = createMemo(() => page("archived", archivedEntries()).items)

  const accept = (group: string) => (source: Draggable) => {
    const data = dragData(source)

    if (!data) return false

    return cozyDropAllowed({
      source: data,
      from: initialGroup(source),
      to: group,
      pinnedProjects: pinnedProjects(),
      projectKeys: recentProjectKeys(),
    })
  }

  const canTail = (group: string | undefined) => {
    if (!group || !drag.active) return false

    if (group === "pinned") return drag.kind === "session" || drag.kind === "project"

    if (group === "recent") return drag.kind === "session"

    if (group.startsWith("projects:")) return drag.kind === "project"

    return false
  }

  // Projects is collapsed or this server has no visible group: offer one tail under the Projects header.
  const projectTail = createMemo(() => {
    if (!drag.active || drag.kind !== "project" || !drag.server) return

    if (viewState.projects && view().projects.some((partition) => partition.server === drag.server)) return

    return `projects:${drag.server}`
  })

  const expanded = (project: CozyProject) => !!viewState.projectsById[project.key]

  const toggleProject = (project: CozyProject) =>
    setViewState("projectsById", project.key, (value: boolean | undefined) => !value)

  const count = (project: CozyProject) => project.sessions.length

  const addProject = () => {
    const target = connections()[0]

    if (!target) return

    pickDirectory({
      server: target.conn,
      title: language.t("command.project.open"),
      multiple: true,
      onSelect: (result) => {
        const ctx = global.serverCtx(ServerConnection.key(target.conn))

        if (ctx) void addProjects(ctx, homeProjectDirectories(result))
      },
    })
  }

  const pinProject = (project: CozyProject) => sessionPins.appendCozy(`p:${project.key}`)
  const unpinProject = (project: CozyProject) => sessionPins.removeCozy(`p:${project.key}`)

  // The row object is reused across updates, so read the live entry instead of the snapshot it was built with.
  const liveEntry = (session: CozySession) => inbox.byKey().get(session.key) ?? session.entry

  const pinSession = (session: CozySession) => {
    const entry = liveEntry(session)

    sessionPins.pinWithCozy(entry.server, entry.session.id)
  }

  const unpinSession = (session: CozySession) => {
    const entry = liveEntry(session)

    sessionPins.unpin(entry.server, entry.session.id)
  }

  const reorderPinned = (initialIndex: number, index: number) => {
    // Reorder inside the complete mixed order, never by replacing it with a possibly partial view.
    const visibleKeys = pinnedKeys()
    const nextKeys = arrayMove(visibleKeys, initialIndex, index)
    const cozy = reorderCozyPins(pinnedBase(), visibleKeys, nextKeys)

    const sessions = (keys: readonly string[]) => keys.flatMap((key) => (key.startsWith("s:") ? [key.slice(2)] : []))

    const visibleSessions = sessions(visibleKeys)
    const nextSessions = sessions(nextKeys)

    if (same(visibleSessions, nextSessions)) {
      sessionPins.setCozyOrder(cozy)

      return
    }

    sessionPins.reorderWithCozy(visibleSessions, nextSessions, cozy)
  }

  const reorderProjects = (partition: CozyPartition, initialIndex: number, index: number) => {
    const all = projects().filter((project) => project.server === partition.server)
    const visible = partition.items.map((project) => project.project.worktree)
    const next = arrayMove(visible, initialIndex, index)

    cozyState.setOrder(
      partition.server,
      reorderProjectOrder(
        all.map((project) => project.project.worktree),
        visible,
        next,
      ),
    )
  }

  const reorderRecent = (key: string, index: number) => {
    const visible = recentKeys()
    const from = visible.indexOf(key)
    const anchor = visible[index]

    if (from !== -1 && anchor) sessionPins.moveRecent(key, anchor, index < from)
  }

  const projectOrder = (server: string) =>
    projects().flatMap((project) => (project.server === server ? [project.project.worktree] : []))

  const projectPage = (server: string) => {
    const partition = view().projects.find((item) => item.server === server)

    return partition ? page(`project-group:${server}`, partition.items).items.map((item) => item.project.worktree) : []
  }

  const dropPinned = (data: CozyDragData, index?: number) => {
    const base = pinnedBase()
    const visible = pinnedKeys()
    const at = index ?? base.length

    if (data.kind === "session") {
      sessionPins.pinSessionAt({
        server: data.server,
        sessionID: data.sessionID,
        identity: data.key,
        index: at,
        base,
        visible,
      })

      return
    }

    sessionPins.pinProjectAt({
      projectKey: data.key,
      index: at,
      base,
      visible,
    })
  }

  const dropRecent = (data: Extract<CozyDragData, { kind: "session" }>, index?: number) => {
    const base = view().recent.map((session) => session.key)
    const visible = recentKeys()

    const before = index !== undefined && index < visible.length
    const anchor = before ? visible[index] : index === undefined ? base.at(-1) : (visible.at(-1) ?? base.at(-1))
    // Activity gathered while pinned must not override the explicit drop position.
    justUnpinned.add(data.key)
    sessionPins.unpinSessionAt(
      { server: data.server, sessionID: data.sessionID, identity: data.key },
      anchor,
      before,
      data.recency,
    )
  }

  const dropProjects = (data: Extract<CozyDragData, { kind: "project" }>, index?: number) => {
    const order = projectOrder(data.server)

    const result = unpinProjectAt({
      state: { cozy: sessionPins.cozyOrder() },
      projectKey: data.key,
      server: data.server,
      worktree: data.worktree,
      index: index ?? order.length,
      projectOrder: order,
      visible: projectPage(data.server),
    })

    cozyState.setOrder(data.server, result.order)
    sessionPins.setCozyOrder(result.cozy)
  }

  const dropAt = (data: CozyDragData, from: string | undefined, to: string, index?: number) => {
    if (
      !cozyDropAllowed({
        source: data,
        from,
        to,
        pinnedProjects: pinnedProjects(),
        projectKeys: recentProjectKeys(),
      })
    )
      return

    if (data.kind === "session") {
      if (to === "pinned") {
        dropPinned(data, index)

        return
      }

      if (to === "recent") dropRecent(data, index)

      return
    }

    if (to === "pinned") {
      dropPinned(data, index)

      return
    }

    if (to.startsWith("projects:")) dropProjects(data, index)
  }

  const appendTail = (data: CozyDragData, to: string) => {
    if (data.kind === "session" && to === "recent") {
      const last = view().recent.at(-1)

      if (last) sessionPins.moveRecent(data.key, last.key, false)

      return
    }

    if (data.kind === "project" && to.startsWith("projects:")) {
      cozyState.setOrder(data.server, appendKey(projectOrder(data.server), data.worktree))

      return
    }

    if (to === "pinned") dropPinned(data)
  }

  const dropTail = (data: CozyDragData, from: string | undefined, to: string) => {
    if (from === to) {
      appendTail(data, to)

      return
    }

    dropAt(data, from, to)
  }

  const reorderGroup = (group: string, key: string, initialIndex: number, index: number) => {
    if (group === "pinned") {
      reorderPinned(initialIndex, index)

      return
    }

    if (group === "recent") {
      reorderRecent(key, index)

      return
    }

    if (!group.startsWith("projects:")) return
    const partition = view().projects.find((item) => item.server === group.slice("projects:".length))

    if (partition) reorderProjects(partition, initialIndex, index)
  }

  const onDragStart = (event: DragStartEvent) => {
    const data = dragData(event.operation.source)

    if (!data) {
      setDrag({ active: false, kind: undefined, server: undefined })

      return
    }

    setDrag({ active: true, kind: data.kind, server: data.server })
  }

  const onDragEnd = (event: DragEndEvent) => {
    try {
      const source = event.operation.source

      if (event.canceled || !isSortable(source)) return
      const data = dragData(source)

      if (!data) return
      const from = groupName(source.initialGroup)

      if (!from) return
      const target = event.operation.target
      // SAFETY: only the Cozy sortables and tails register here, and they write one of these shapes.
      const targetData = target?.data as CozyDropData | undefined

      if (target && isTailData(targetData)) {
        dropTail(data, from, targetData.group)

        return
      }

      if (!isSortable(target)) return
      const to = groupName(source.group)

      if (!to) return

      if (from === to) {
        if (source.initialIndex === source.index) return
        reorderGroup(to, data.key, source.initialIndex, source.index)

        return
      }

      dropAt(data, from, to, source.index)
    } finally {
      setDrag({ active: false, kind: undefined, server: undefined })
    }
  }

  const visibleSessions = createMemo(() => {
    const list: InboxEntry[] = []
    const live = inbox.byKey()

    for (const item of view().pinned) {
      if (item.kind === "session") {
        list.push(live.get(item.session.key) ?? item.session.entry)

        continue
      }

      if (expanded(item.project)) {
        for (const session of page(`pinned:${item.project.key}`, item.project.sessions).items)
          list.push(live.get(session.key) ?? session.entry)
      }
    }

    if (viewState.projects) {
      for (const partition of view().projects) {
        for (const project of page(`project-group:${partition.server}`, partition.items).items) {
          if (!expanded(project)) continue

          for (const session of page(`project:${project.key}`, project.sessions).items)
            list.push(live.get(session.key) ?? session.entry)
        }
      }
    }

    if (viewState.recent) {
      for (const session of page("recent", view().recent).items) list.push(live.get(session.key) ?? session.entry)
    }

    return list
  })

  createEffect(() => inbox.loadBranches(visibleSessions()))

  const projectRow = (project: CozyProject) => (
    <>
      <CozyProjectRow
        project={project}
        count={count(project)}
        expanded={expanded(project)}
        onToggle={() => toggleProject(project)}
        onPin={() => pinProject(project)}
        onUnpin={() => unpinProject(project)}
        actions={actions}
        onViewHistory={browse}
      />
      <Show when={expanded(project)}>
        <div data-cozy-project-body class="flex flex-col ps-3">
          <For each={page(`project:${project.key}`, project.sessions).items}>
            {(session) => (
              <CozySessionRow
                session={session}
                inbox={inbox}
                showAvatar={false}
                onPin={() => pinSession(session)}
                onUnpin={() => unpinSession(session)}
              />
            )}
          </For>
          <CozyPager
            less={page(`project:${project.key}`, project.sessions).less}
            more={page(`project:${project.key}`, project.sessions).more}
            onLess={() => less(`project:${project.key}`)}
            onMore={() => more(`project:${project.key}`, project.sessions.length)}
          />
        </div>
      </Show>
    </>
  )

  const sessionRow = (session: CozySession, archived = false) => (
    <CozySessionRow
      session={session}
      inbox={inbox}
      archived={archived}
      onPin={() => pinSession(session)}
      onUnpin={() => unpinSession(session)}
      onDelete={() =>
        void dialog.show(() => {
          const current = liveEntry(session)

          return <DeleteDialog title={current.session.title} onConfirm={() => void inbox.remove(current)} />
        })
      }
    />
  )

  const pinnedRow = (item: CozyItem) => (item.kind === "project" ? projectRow(item.project) : sessionRow(item.session))

  const sessionDrag = (session: CozySession): CozyDragData => {
    const entry = liveEntry(session)

    return {
      kind: "session",
      key: session.key,
      server: entry.server,
      sessionID: entry.session.id,
      projectKey: resolveProject(entry),
      recency: sessionRecency(entry.session),
    }
  }

  const projectDrag = (project: CozyProject): CozyDragData => ({
    kind: "project",
    key: project.key,
    server: project.server,
    worktree: project.project.worktree,
  })

  return (
    <div data-slot="sidebar-cozy" class="flex min-h-0 flex-1 flex-col">
      <Show
        when={!inbox.loading()}
        fallback={
          <div class="flex justify-center p-2">
            <Loader role="img" aria-hidden="false" aria-label={language.t("common.loading")} />
          </div>
        }
      >
        <DragDropProvider
          sensors={[
            PointerSensor.configure({
              activationConstraints: [new PointerActivationConstraints.Distance({ value: 4 })],
              preventActivation: (event) =>
                event.target instanceof Element &&
                !!event.target.closest("[data-cozy-pin], [data-project-action], [data-cozy-project-body]"),
            }),
          ]}
          modifiers={[RestrictToVerticalAxis]}
          plugins={(defaults) => [
            ...defaults.filter((plugin) => plugin !== Accessibility),
            Feedback.configure({ dropAnimation: null }),
          ]}
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
        >
          <div
            data-slot="sidebar-cozy-scroll"
            data-scrollable
            class="relative -me-[var(--sidebar-inset-end,3px)] flex min-h-0 flex-1 flex-col gap-[10px] overflow-y-auto pb-1 [scrollbar-gutter:stable]"
          >
            <Show when={view().pinned.length > 0}>
              <div
                role="group"
                aria-labelledby="sidebar-cozy-pinned"
                class="relative flex shrink-0 flex-col gap-px pb-0.5"
              >
                <CozySectionHeader
                  id="sidebar-cozy-pinned"
                  label={language.t("sidebar.cozy.section.pinned")}
                  expanded={viewState.pinned}
                  onToggle={() => setViewState("pinned", (value: boolean) => !value)}
                />
                <Show
                  when={viewState.pinned}
                  fallback={
                    <Show when={canTail("pinned")}>
                      <div class="absolute inset-x-0 bottom-0 z-10">
                        <CozyDropTail group="pinned" accept={accept("pinned")} />
                      </div>
                    </Show>
                  }
                >
                  <For each={pinnedKeys()}>
                    {(key, index) => (
                      <Show keyed when={pinnedByKey().get(key)}>
                        {(item) => (
                          <CozySortable
                            id={`pinned:${key}`}
                            index={index()}
                            group="pinned"
                            type={item.kind}
                            data={() =>
                              item.kind === "project" ? projectDrag(item.project) : sessionDrag(item.session)
                            }
                            accept={accept("pinned")}
                          >
                            {pinnedRow(item)}
                          </CozySortable>
                        )}
                      </Show>
                    )}
                  </For>
                  <Show when={canTail("pinned")}>
                    <div class="absolute inset-x-0 bottom-0 z-10">
                      <CozyDropTail group="pinned" accept={accept("pinned")} />
                    </div>
                  </Show>
                </Show>
              </div>
            </Show>

            <Show when={view().pinned.length === 0 && canTail("pinned")}>
              <div class="absolute inset-x-0 top-0 z-20 flex flex-col gap-px rounded-md bg-v2-background-bg-base p-1 shadow-[var(--v2-elevation-floating)]">
                <div class="px-2 text-12-regular text-v2-text-text-muted">
                  {language.t("sidebar.cozy.section.pinned")}
                </div>
                <CozyDropTail group="pinned" accept={accept("pinned")} />
              </div>
            </Show>

            <div role="group" aria-labelledby="sidebar-cozy-projects" class="flex shrink-0 flex-col gap-px pb-0.5">
              <CozySectionHeader
                id="sidebar-cozy-projects"
                label={language.t("sidebar.organize.projects")}
                expanded={viewState.projects}
                onToggle={() => setViewState("projects", (value: boolean) => !value)}
                onAdd={addProject}
                addLabel={language.t("home.project.add")}
              />
              <Show when={viewState.projects}>
                <For each={view().projects}>
                  {(partition) => {
                    const group = `projects:${partition.server}`

                    return (
                      <div class="relative flex min-w-0 flex-col">
                        <Show when={servers.visible.length > 1}>
                          <div class="flex h-6 items-center px-2 text-12-regular text-v2-text-text-muted">
                            {servers.label(servers.list.find((conn) => ServerConnection.key(conn) === partition.server)!)}
                          </div>
                        </Show>
                        <For each={page(`project-group:${partition.server}`, partition.items).items}>
                          {(project, index) => (
                            <CozySortable
                              id={`projects:${partition.server}:${project.key}`}
                              index={index()}
                              group={group}
                              type="project"
                              data={() => projectDrag(project)}
                              accept={accept(group)}
                            >
                              {projectRow(project)}
                            </CozySortable>
                          )}
                        </For>
                        <CozyPager
                          less={page(`project-group:${partition.server}`, partition.items).less}
                          more={page(`project-group:${partition.server}`, partition.items).more}
                          onLess={() => less(`project-group:${partition.server}`)}
                          onMore={() => more(`project-group:${partition.server}`, partition.items.length)}
                        />
                        <Show when={canTail(group)}>
                          <div class="absolute inset-x-0 bottom-0 z-10">
                            <CozyDropTail group={group} accept={accept(group)} />
                          </div>
                        </Show>
                      </div>
                    )
                  }}
                </For>
              </Show>
              <Show when={projectTail()}>
                {(group) => <CozyDropTail group={group()} accept={accept(group())} />}
              </Show>
            </div>

            <Show when={view().recent.length > 0 || canTail("recent")}>
              <div role="group" aria-labelledby="sidebar-cozy-recent" class="relative flex shrink-0 flex-col gap-px pb-0.5">
                <CozySectionHeader
                  id="sidebar-cozy-recent"
                  label={language.t("sidebar.inbox.section.recent")}
                  expanded={viewState.recent}
                  onToggle={() => setViewState("recent", (value: boolean) => !value)}
                />
                <Show
                  when={viewState.recent}
                  fallback={
                    <Show when={canTail("recent")}>
                      <div class="absolute inset-x-0 bottom-0 z-10">
                        <CozyDropTail group="recent" accept={accept("recent")} />
                      </div>
                    </Show>
                  }
                >
                  <For each={recentKeys()}>
                    {(key, index) => (
                      <Show when={recentByKey().get(key)}>
                        {(session) => (
                          <CozySortable
                            id={`recent:${key}`}
                            index={index()}
                            group="recent"
                            type="session"
                            data={() => sessionDrag(session())}
                            accept={accept("recent")}
                          >
                            {sessionRow(session())}
                          </CozySortable>
                        )}
                      </Show>
                    )}
                  </For>
                  <CozyPager
                    less={page("recent", view().recent).less}
                    more={page("recent", view().recent).more}
                    onLess={() => less("recent")}
                    onMore={() => more("recent", view().recent.length)}
                  />
                  <Show when={canTail("recent")}>
                    <div class="absolute inset-x-0 bottom-0 z-10">
                      <CozyDropTail group="recent" accept={accept("recent")} />
                    </div>
                  </Show>
                </Show>
              </div>
            </Show>

            <Show
              when={
                !drag.active &&
                view().pinned.length === 0 &&
                view().projects.length === 0 &&
                view().recent.length === 0
              }
            >
              <div class="px-1.5 py-2 text-[13px] leading-4 text-v2-text-text-faint">
                {language.t("sidebar.inbox.empty")}
              </div>
            </Show>

            <Show when={archivedEntries().length > 0}>
              <div
                role="group"
                aria-labelledby="sidebar-cozy-archived"
                class="flex shrink-0 flex-col gap-px pb-0.5"
              >
                <CozySectionHeader
                  id="sidebar-cozy-archived"
                  label={language.t("sidebar.cozy.section.archived")}
                  expanded={viewState.archived}
                  onToggle={() => setViewState("archived", (value: boolean) => !value)}
                />
                <Show when={viewState.archived}>
                  <For each={archivedRows()}>
                    {(entry: InboxEntry) => sessionRow({ key: sessionKey(entry), entry, pinned: false }, true)}
                  </For>
                  <CozyPager
                    less={page("archived", archivedEntries()).less}
                    more={page("archived", archivedEntries()).more}
                    onLess={() => less("archived")}
                    onMore={() => more("archived", archivedEntries().length)}
                  />
                </Show>
              </div>
            </Show>
          </div>
        </DragDropProvider>
      </Show>
    </div>
  )
}
