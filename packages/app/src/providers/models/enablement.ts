import { createMemo, createResource, type Accessor } from "solid-js"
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

  const [catalog, { refetch }] = createResource(
    () => [serverSdk.connection.status(), current()] as const,
    async ([status, directory]) => {
      if (status !== "connected") return []

      return (await serverSdk.api.model.list({ location: { directory }, includeDisabled: true })).data
    },
  )

  const items = createMemo<ManagedModel[]>(() =>
    (catalog() ?? []).map((model) => {
      const provider = providers.all().get(model.providerID)
      const cost = model.cost.find((entry) => entry.tier === undefined) ?? model.cost[0]

      return {
        id: model.id,
        name: model.name,
        providerID: model.providerID,
        disabled: model.disabled ?? false,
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
    }),
  )

  /** Writes the user's choice, then refreshes the catalogs this client renders. */
  async function write(changes: ReadonlyArray<{ providerID: string; modelID: string; disabled: boolean }>) {
    if (!changes.length) return

    await serverSdk.api.experimental.config.update({
      models: changes.map((item) => ({
        providerID: item.providerID,
        modelID: item.modelID,
        disabled: item.disabled,
      })),
    })

    await data.location.model.sync({ directory: current() })
    void refetch()
  }

  return {
    ready: () => !catalog.loading,
    items,
    write,
  }
}
