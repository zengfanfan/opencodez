export * as PluginEnablement from "./enablement.js"

import path from "path"
import { sameDirectory } from "@opencode/util/path"
import type { Plugin } from "@opencode/schema/plugin"
import type { Config } from "../config.js"
import type { ConfigPluginSource } from "../config/plugin/source.js"

type Operation = ConfigPluginSource.Operation
export type Candidate = { readonly id?: string; readonly source?: string }

export function selector(pattern: string, value: string) {
  return pattern === "*" || (pattern.endsWith(".*") ? value.startsWith(pattern.slice(0, -1)) : pattern === value)
}

export function wildcard(value: string) {
  return value === "*" || value.endsWith(".*")
}

export function sameSource(a: string, b: string) {
  if (a === b) return true
  if (path.isAbsolute(a) && path.isAbsolute(b)) return sameDirectory(a, b)
  // A registry reference can change versions without becoming a different plugin.
  const registry = /^(@[^/@]+\/[^/@]+|[^/@:]+)(?:@[^/:]+)?$/
  const name = registry.exec(a)?.[1]
  return name !== undefined && name === registry.exec(b)?.[1]
}

export function source(value: Plugin.Source | undefined) {
  return value?.type === "package" ? value.target : value?.type === "local" ? value.path : undefined
}

export function rank(scope: Config.PluginScope | undefined) {
  if (scope === "global") return 0
  if (scope === "project") return 1
  return scope === "managed" ? 3 : 2
}

export function rules(operations: readonly Operation[], candidate: Candidate) {
  const matches = (pattern: string) =>
    pattern === "*" ||
    (candidate.id !== undefined && selector(pattern, candidate.id)) ||
    (candidate.source !== undefined && (sameSource(pattern, candidate.source) || selector(pattern, candidate.source)))
  const allowed = [true, true, true, true]
  const exact = [true, true, true, true]
  const toggled = new Map<number, boolean>()
  for (const operation of operations) {
    const scope = rank(operation.scope)
    if (operation.type === "toggle") {
      // A declaration says where to load the plugin from. An explicit switch owns the
      // running decision for its scope, regardless of where the declaration is listed.
      if (
        candidate.id === operation.target ||
        (operation.source !== undefined &&
          candidate.source !== undefined &&
          sameSource(operation.source, candidate.source))
      )
        toggled.set(scope, operation.enabled)
      continue
    }
    if (!matches(operation.target)) continue
    if (operation.type === "add") {
      allowed[scope] = true
      exact[scope] = true
    } else if (wildcard(operation.target)) {
      allowed[scope] = false
    } else {
      exact[scope] = false
    }
  }
  for (const [scope, enabled] of toggled) exact[scope] = enabled
  return {
    globalEnabled: !!(allowed[0] && exact[0]),
    projectEnabled: !!exact[1],
    ...(allowed[1] && allowed[2] && exact[2] && allowed[3] && exact[3] ? {} : { projectBlocked: true }),
  }
}

export function allows(rules: NonNullable<Plugin.Info["enablement"]>) {
  return rules.globalEnabled && rules.projectEnabled && !rules.projectBlocked
}

/** A different source can declare the same ID, even when one configured source is already known. */
export function restrictsUnknown(operations: readonly Operation[], internalIDs: ReadonlySet<string>) {
  return operations.some((operation) => {
    if (operation.type === "add" || (operation.type === "toggle" && operation.enabled) || operation.target === "*")
      return false
    if (internalIDs.has(operation.target)) return false
    return !allows(
      rules(operations, {
        id: operation.target,
        source: operation.type === "toggle" ? operation.source : undefined,
      }),
    )
  })
}
