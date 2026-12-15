#!/usr/bin/env node
// Turn the output of check-release.mjs into GitHub issue notifications.
//
// Keep the open tracking issue and its discussion when the candidate changes.

import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { spawnSync } from "node:child_process"

const LABEL = "opencodez-release"
const args = process.argv.slice(2)
const file = args.find((arg) => !arg.startsWith("--"))
const dryRun = args.some((arg) => arg === "--dry-run" || arg === "--dry-run=true")
const repo = process.env.GITHUB_REPOSITORY

if (args.includes("--self-test")) {
  const open = { number: 49, title: "Stable release candidate: v2.4.5", state: "OPEN", labels: [{ name: LABEL }] }
  const closed = { ...open, state: "CLOSED" }
  assert.deepEqual(plan([open], "v2.5.1"), { action: "edit", issue: open })
  assert.equal(plan([open], "v2.4.5").action, "skip")
  assert.equal(plan([closed], "v2.4.5").action, "skip")
  assert.equal(plan([closed], "v2.5.1").action, "create")
  assert.equal(plan([{ ...open, labels: [] }], "v2.5.1").action, "create")
  console.log("self-test passed")
  process.exit(0)
}

if (!file) throw new Error("usage: node release-notify.mjs <check.json> [--dry-run]")
if (!repo) throw new Error("GITHUB_REPOSITORY is required")

const result = JSON.parse(readFileSync(file, "utf8"))
const selected = result.selected

if (!selected) {
  console.log("No stable candidate; nothing to do.")
  process.exit(0)
}

function gh(command, input) {
  const run = spawnSync("gh", command, { encoding: "utf8", input })

  if (run.status !== 0) {
    throw new Error(`gh ${command.join(" ")} failed: ${(run.stderr || run.stdout).trim()}`)
  }

  return run.stdout
}

function mentionsTag(title, tag) {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return new RegExp(`(^|[^0-9A-Za-z])${escaped}([^0-9A-Za-z]|$)`).test(title)
}

function hasLabel(issue) {
  return (issue.labels ?? []).some((label) => label.name === LABEL)
}

function pairText(pair) {
  if (!pair) return "none"
  return `${pair.earlier} -> ${pair.later} (${pair.days.toFixed(1)} days)`
}

function plan(issues, tag) {
  const labeled = issues.filter(hasLabel)
  const tracked = labeled.find((issue) => mentionsTag(issue.title, tag))
  if (tracked) return { action: "skip", issue: tracked }

  const open = labeled.find((issue) => issue.state === "OPEN")
  return open ? { action: "edit", issue: open } : { action: "create" }
}

function ensureLabel() {
  if (dryRun) return

  const run = spawnSync(
    "gh",
    ["label", "create", LABEL, "--repo", repo, "--color", "0E8A16", "--description", "Scheduled upstream release check"],
    { encoding: "utf8" },
  )

  if (run.status !== 0 && !/already exists/i.test(run.stderr ?? "")) {
    throw new Error(`could not create label ${LABEL}: ${(run.stderr || run.stdout).trim()}`)
  }
}

function issueBody() {
  const candidates = result.candidates
    .map((candidate) => `- \`${candidate.tag}\` (${candidate.publishedAt.slice(0, 10)})`)
    .join("\n")

  return [
    "The scheduled upstream release check selected a new stable candidate.",
    "",
    `- Current base: \`${result.base}\``,
    `- Selected: \`${selected}\``,
    result.pair ? `- Qualifying pair: ${pairText(result.pair)}` : "- Reason: the latest release is more than 3 days old.",
    "",
    "Newer releases:",
    candidates,
    "",
    "Create the branch with:",
    "",
    `    script/fork/new-release.cmd ${selected}`,
    "",
    "After the branch and personal release are done, close this issue.",
    "",
    "This issue was created automatically. No branch or release was created.",
  ].join("\n")
}

const issues = JSON.parse(
  gh(["issue", "list", "--repo", repo, "--label", LABEL, "--state", "all", "--limit", "100", "--json", "number,title,state,labels,url"]),
)

const { action, issue } = plan(issues, selected)
if (action === "skip") {
  console.log(`Already tracked by #${issue.number} (${issue.state}): ${issue.title}`)
  process.exit(0)
}

const title = `[opencodez] Stable release candidate: ${selected}`
const body = issueBody()

if (dryRun) {
  console.log(action === "edit" ? `Would update #${issue.number}: ${title}` : `Would create issue: ${title}`)
  console.log(body)
  process.exit(0)
}

if (action === "edit") {
  gh(["issue", "edit", String(issue.number), "--repo", repo, "--title", title, "--body-file", "-"], body)
  console.log(`Updated #${issue.number}: ${title}`)
  process.exit(0)
}

ensureLabel()
const created = gh(
  ["issue", "create", "--repo", repo, "--title", title, "--body-file", "-", "--label", LABEL],
  body,
)
console.log(`Created issue: ${created.trim()}`)
