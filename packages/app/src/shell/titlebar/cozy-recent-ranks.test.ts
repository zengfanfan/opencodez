import { describe, expect, test } from "bun:test"
import { moveRecentRank, promoteRecentRank, recentRankKeys, syncRecentRanks } from "./cozy-recent-ranks"

describe("Cozy integer ranks", () => {
  test("moves down across occupied positions and leaves ranks outside the interval alone", () => {
    const ranks = {
      head: { rank: 3001 },
      source: { rank: 3000, recency: 7 },
      middle: { rank: 2450 },
      target: { rank: 2000 },
      tail: { rank: 1999 },
    }

    const next = moveRecentRank(ranks, "source", "target", false)

    expect(next).toEqual({
      head: { rank: 3001 },
      source: { rank: 2000, recency: 7 },
      middle: { rank: 2451 },
      target: { rank: 2001 },
      tail: { rank: 1999 },
    })
    expect(moveRecentRank(next, "source", "target", false)).toBe(next)
    const back = moveRecentRank(next, "source", "middle", true)
    expect(recentRankKeys(back)).toEqual(recentRankKeys(ranks))
    expect(back.head).toBe(ranks.head)
    expect(back.tail).toBe(ranks.tail)
    expect(ranks.source.rank).toBe(3000)
  })

  test("inserts an unranked pinned row at its drop position", () => {
    const ranks = { first: { rank: 4 }, last: { rank: 2 } }
    expect(recentRankKeys(moveRecentRank(ranks, "unpinned", "first", false))).toEqual(["first", "unpinned", "last"])
    expect(recentRankKeys(moveRecentRank(ranks, "unpinned", "last", false))).toEqual(["first", "last", "unpinned"])
  })

  test("migrates previous manual order and inserts omitted and late sessions by time", () => {
    const rows = [
      { key: "latest", recency: 50 },
      { key: "unsaved", recency: 40 },
      { key: "old", recency: 10 },
      { key: "manuallyBelowOld", recency: 30 },
    ]

    const migrated = syncRecentRanks({}, ["latest", "old", "manuallyBelowOld"], rows)
    expect(recentRankKeys(migrated)).toEqual(["latest", "unsaved", "old", "manuallyBelowOld"])

    const loaded = syncRecentRanks(migrated, [], [...rows, { key: "late", recency: 5 }])
    expect(recentRankKeys(loaded)).toEqual(["latest", "unsaved", "old", "manuallyBelowOld", "late"])
  })

  test("gives creations and new prompts the next rank, leaving gaps and ignoring stale recency", () => {
    const initial = syncRecentRanks(
      {},
      [],
      [
        { key: "old", recency: 10 },
        { key: "other", recency: 20 },
      ],
    )

    promoteRecentRank(initial, "new", 15, true)
    expect(initial.new).toEqual({ rank: 3, recency: 15 })

    const promoted = syncRecentRanks(
      initial,
      [],
      [
        { key: "old", recency: 30 },
        { key: "other", recency: 19 },
      ],
    )

    expect(promoted).toEqual({
      old: { rank: 4, recency: 30 },
      other: { rank: 2, recency: 20 },
      new: { rank: 3, recency: 15 },
    })
    expect(syncRecentRanks(promoted, [], [{ key: "old", recency: 30 }])).toBe(promoted)
  })
})
