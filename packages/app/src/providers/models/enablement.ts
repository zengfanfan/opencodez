import { createEffect, createMemo, createResource, createSignal, type Accessor } from "solid-js"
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
  /** The list the user was looking at; a list older than the click cannot confirm the choice. */
  seen: unknown
}

export const modelKey = (model: ModelRef) => `${model.providerID}:${model.id}`

/**
 * The choices a list has answered: it was loaded after the click and either agrees or no longer lists the model.
 * Anything else is still the server's older answer and must not pull a switch back.
 */
export function settledChoices(
  models: readonly (ModelRef & { disabled?: boolean })[],
  choices: ReadonlyMap<string, Choice>,
) {
  if (!choices.size) return []

  const listed = models.flatMap((model) => {
    const key = modelKey(model)
    const choice = choices.get(key)

    return choice && choice.seen !== models && choice.disabled === (model.disabled ?? false) ? [key] : []
  })
  const keys = new Set(models.map(modelKey))

  choices.forEach((choice, key) => {
    if (choice.seen !== models && !keys.has(key)) listed.push(key)
  })

  return listed
}

/**
 * The models the server can use, plus which ones the user switched off.
 *
 * The list itself is the server's answer: catalog, credentials and policy decide it, and a model the server cannot
 * use is never listed, because no switch could help it. The switch owns `disabled` alone, written as
 * `providers.<id>.models.<id>.disabled`.
 *
 * `directory` is the location to read and write; Settings omits it and gets the default location, which keeps this
 * usable outside a Location provider.
 */
export function useManagedModels(directory?: Accessor<string | undefined>) {
  const serverSdk = useServerSDK()
  const data = useData()
  const current = () => directory?.() ?? data.location.default().directory
  const providers = useProviders(current)

  const [choice, setChoice] = createSignal<Map<string, Choice>>(new Map(), { equals: false })

  const [catalog, { refetch }] = createResource(
    () => [serverSdk.connection.status(), current()] as const,
    async ([status, directory]) => {
      if (status !== "connected") return []

      return (await serverSdk.api.model.list({ location: { directory }, includeDisabled: true })).data
    },
  )

  createEffect(() => {
    const rows = catalog()

    if (!rows) return

    const settled = settledChoices(rows, choice())

    if (!settled.length) return

    setChoice((previous) => {
      const next = new Map(previous)
      settled.forEach((key) => next.delete(key))
      return next
    })
  })

  const items = createMemo<ManagedModel[]>(() => {
    const choices = choice()

    return (catalog() ?? []).map((model) => {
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
   * The endpoint replaces the whole switched-off set, so the change is applied over what this client already knows.
   * That is the same list the server built the catalog from, and a write republishes it.
   */
  async function write(changes: ReadonlyArray<{ providerID: string; modelID: string; disabled: boolean }>) {
    if (!changes.length) return

    const keys = changes.map((item) => modelKey({ providerID: item.providerID, id: item.modelID }))
    const seen = catalog()
    const changed = new Set(keys)

    const next = new Set(
      (seen ?? []).flatMap((model) => {
        const key = modelKey(model)
        if (changed.has(key)) return []
        // A model the user switched off here is in this set; one the server cannot use is not.
        return model.disabled ? [key] : []
      }),
    )
    changes.forEach((item, index) => {
      if (item.disabled) next.add(keys[index])
      else next.delete(keys[index])
    })

    setChoice((previous) => {
      const value = new Map(previous)
      changes.forEach((item, index) => value.set(keys[index], { disabled: item.disabled, seen }))
      return value
    })

    try {
      await serverSdk.api.experimental.model.enablement({ disabled: [...next] })
    } catch (cause) {
      setChoice((previous) => {
        const value = new Map(previous)
        keys.forEach((key) => value.delete(key))
        return value
      })
      throw cause
    }

    // Only this list needs reloading: it asks for disabled models, while the location catalog does not and already
    // refreshes on `model.updated` without fetching it here a second time.
    void refetch()
  }

  return {
    ready: () => !catalog.loading,
    items,
    write,
  }
}
