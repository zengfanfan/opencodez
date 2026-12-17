import { createEffect, createMemo, createResource, createSignal, onCleanup, type Accessor } from "solid-js"
import { useProviders } from "@/providers/catalog/providers"
import { useData } from "@/runtime/server/current"
import { useServerSDK } from "@/runtime/server/client"

export type ManagedModel = {
  id: string
  name: string
  providerID: string
  /** The user switched this model off. */
  disabled: boolean
  cost: { input: number }
  provider: { id: string; name: string; canonical?: string; integrationID?: string }
}

export type ModelRef = { providerID: string; id: string }

export type Choice = {
  disabled: boolean
  /** Requests already started when the server accepted this write. */
  after?: number
}

export const modelKey = (model: ModelRef) => `${model.providerID}:${model.id}`

/**
 * A list requested after the write was accepted is authoritative, including a later choice made in another window.
 */
export function settledChoices(version: number, choices: ReadonlyMap<string, Choice>) {
  return [...choices].flatMap(([key, choice]) => (choice.after !== undefined && version > choice.after ? [key] : []))
}

/**
 * The models the server can use, plus which ones the user switched off.
 *
 * The list itself is the server's answer: catalog, credentials and policy decide it, and a model the server cannot
 * use is never listed, because no switch could help it. The switch owns the server-wide `disabled` preference.
 *
 * `directory` selects the catalog; Settings omits it and gets the default location, which keeps this
 * usable outside a Location provider.
 */
export function useManagedModels(directory?: Accessor<string | undefined>) {
  const serverSdk = useServerSDK()
  const data = useData()
  const current = () => directory?.() ?? data.location.default().directory
  const providers = useProviders(current)

  const [choice, setChoice] = createSignal<Map<string, Choice>>(new Map(), { equals: false })
  let writes = Promise.resolve()
  let version = 0

  const [catalog, { refetch }] = createResource(
    () => [serverSdk.connection.status(), current()] as const,
    async ([status, directory]) => {
      if (status !== "connected") return
      const requested = ++version
      const response = await serverSdk.api.model.list({ location: { directory }, includeDisabled: true })

      return { directory, rows: response.data, version: requested }
    },
  )

  // A credential change can revoke only Go while another provider remains usable.
  // Keep unrelated switches mounted, but never carry Go rows across a Go revocation.
  const [invalidated, setInvalidated] = createSignal(0)
  const refresh = () => {
    setInvalidated(version)
    void refetch()
  }

  const currentCatalog = () => {
    // Keep the current list visible during refetch, without showing another directory's models.
    const value = catalog.state === "ready" || catalog.state === "refreshing" ? catalog.latest : undefined

    return value && value.directory === current() ? value : undefined
  }

  onCleanup(
    serverSdk.event.on("credential.switched", (event) => {
      if (event.data.integrationID === "opencode-go") refresh()
    }),
  )
  onCleanup(
    serverSdk.event.on("model.updated", (event) => {
      if (event.location && event.location.directory !== current()) return
      if (event.data.goInvalidated) refresh()
      else void refetch()
    }),
  )

  createEffect(() => {
    const current = currentCatalog()

    if (!current || catalog.state !== "ready") return

    const settled = settledChoices(current.version, choice())

    if (!settled.length) return

    setChoice((previous) => {
      const next = new Map(previous)
      settled.forEach((key) => next.delete(key))

      return next
    })
  })

  const items = createMemo<ManagedModel[]>(() => {
    const choices = choice()

    const current = currentCatalog()
    if (!current) return []
    const rows =
      current.version > invalidated() ? current.rows : current.rows.filter((item) => item.providerID !== "opencode-go")
    return rows.map((model) => {
      const provider = providers.all().get(model.providerID)
      const cost = model.cost.find((entry) => entry.tier === undefined) ?? model.cost[0]

      return {
        id: model.id,
        name: model.name,
        providerID: model.providerID,
        disabled: choices.get(modelKey(model))?.disabled ?? model.disabled ?? false,
        cost: { input: cost?.input ?? 0 },
        provider: provider
          ? {
              id: provider.id,
              name: provider.name,
              canonical: provider.canonical,
              integrationID: provider.integrationID,
            }
          : { id: model.providerID, name: model.providerID },
      }
    })
  })

  /**
   * Writes the user's choice. The switch shows it at once; a failed write drops it and reports, so the switch returns
   * to what the server actually has.
   *
   * Send only touched models, with clicks from this dialog submitted in order.
   */
  async function write(changes: ReadonlyArray<{ providerID: string; modelID: string; disabled: boolean }>) {
    if (!changes.length) return

    const location = { directory: current() }

    const updates = changes.map((item) => ({
      key: modelKey({ providerID: item.providerID, id: item.modelID }),
      disabled: item.disabled,
    }))

    const pending = new Map(updates.map((item) => [item.key, { disabled: item.disabled }]))

    setChoice((previous) => {
      const value = new Map(previous)
      pending.forEach((item, key) => value.set(key, item))

      return value
    })

    const request = writes.then(() => data.location.model.setEnablement({ location, changes: updates }))
    writes = request.then(() => undefined, () => undefined)

    try {
      await request
    } catch (cause) {
      setChoice((previous) => {
        const value = new Map(previous)
        pending.forEach((item, key) => {
          if (value.get(key) === item) value.delete(key)
        })

        return value
      })
      throw cause
    }

    setChoice((previous) => {
      const value = new Map(previous)
      pending.forEach((item, key) => {
        if (value.get(key) === item) value.set(key, { disabled: item.disabled, after: version })
      })

      return value
    })
    void refetch()
  }

  return {
    ready: () => !!currentCatalog() || !catalog.loading,
    items,
    write,
  }
}
