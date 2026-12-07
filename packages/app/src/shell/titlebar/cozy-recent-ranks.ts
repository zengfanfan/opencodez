export type RecentRanks = Record<string, { rank: number; recency?: number }>

export type RecentRankRow = { key: string; recency: number }

function compareRecentRows([a, at]: [string, number], [b, bt]: [string, number]) {
  return bt - at || a.localeCompare(b)
}

export function recentRankKeys(ranks: RecentRanks) {
  return Object.keys(ranks).sort((a, b) => ranks[b]!.rank - ranks[a]!.rank || a.localeCompare(b))
}

export function promoteRecentRank(ranks: RecentRanks, key: string, recency: number, created = false) {
  const previous = ranks[key]

  if (previous?.recency !== undefined && (previous.recency > recency || (!created && previous.recency === recency)))
    return

  const highest = Object.values(ranks).reduce((max, item) => Math.max(max, item.rank), 0)
  ranks[key] = { rank: previous?.rank === highest ? highest : highest + 1, recency }
}

/** Shift only occupied ranks crossed by this move. Promotion can leave gaps in that interval. */
export function moveRecentRank(ranks: RecentRanks, key: string, anchor: string, before: boolean) {
  const target = ranks[anchor]

  if (!target || key === anchor) return ranks

  const source = ranks[key]

  if (!source) {
    const step = before ? 1 : -1
    const rank = target.rank + step
    const next = { ...ranks }
    next[key] = { rank }

    for (const [id, item] of Object.entries(ranks)) {
      if ((item.rank - rank) * step >= 0) next[id] = { ...item, rank: item.rank + step }
    }

    return next
  }

  const down = source.rank > target.rank
  const rank = target.rank + (before ? Number(down) : -Number(!down))

  if (source.rank === rank) return ranks

  const next = { ...ranks }
  next[key] = { ...source, rank }

  for (const [id, item] of Object.entries(ranks)) {
    const crossed = down ? item.rank >= rank && item.rank < source.rank : item.rank <= rank && item.rank > source.rank

    if (crossed) next[id] = { ...item, rank: item.rank + (down ? 1 : -1) }
  }

  return next
}

/** Seed old rows by time while retaining the relative order of the previous saved list. */
export function syncRecentRanks(
  current: RecentRanks,
  legacy: readonly string[],
  rows: readonly RecentRankRow[],
  justUnpinned?: ReadonlySet<string>,
) {
  if (!legacy.length && rows.every(({ key, recency }) => (current[key]?.recency ?? -Infinity) >= recency))
    return current

  const byKey = new Map(rows.map((row) => [row.key, row.recency]))
  const ordered = [...byKey].sort(compareRecentRows)
  let next = current

  if (legacy.length || (!Object.keys(current).length && ordered.length)) {
    const saved = new Set(legacy)
    const keys = legacy.length ? [...legacy] : ordered.map(([key]) => key)

    if (legacy.length) {
      for (const [key, time] of ordered.toReversed()) {
        if (saved.has(key)) continue
        const index = keys.findIndex((item) => compareRecentRows([key, time], [item, byKey.get(item) ?? Infinity]) < 0)
        keys.splice(index < 0 ? keys.length : index, 0, key)
      }
    }

    next = Object.fromEntries(keys.map((key, index) => [key, { rank: keys.length - index, recency: byKey.get(key) }]))
  }

  for (const [key, recency] of ordered.toReversed()) {
    const previous = next[key]

    if (previous) {
      if (previous.recency !== undefined && previous.recency >= recency) continue

      if (next === current) next = { ...current }

      if (previous.recency === undefined || justUnpinned?.has(key)) next[key] = { ...previous, recency }
      else promoteRecentRank(next, key, recency)
      continue
    }

    // Index hydration can surface older rows long after mount. Place them among the loaded ranks by time.
    const loaded = ordered.filter(([id]) => next[id]).sort(([a], [b]) => next[b]!.rank - next[a]!.rank)
    const older = loaded.find((item) => compareRecentRows([key, recency], item) < 0)
    const anchor = older ?? loaded.at(-1)

    if (anchor) next = moveRecentRank(next, key, anchor[0], !!older)
    else {
      next = { ...next }
      promoteRecentRank(next, key, recency)
    }

    next[key] = { ...next[key]!, recency }
  }

  return next
}
