import { GoModelStatus } from "@/providers/models/go-status"
import { Button } from "@opencode/ui/button"
import { Key } from "@solid-primitives/keyed"
import { Dialog, DialogBody, DialogHeader, DialogTitleGroup } from "@opencode/ui/dialog"
import { Icon } from "@opencode/ui/icon"
import { Switch } from "@opencode/ui/switch"
import { TextInput } from "@opencode/ui/text-input"
import { useFilteredList } from "@opencode/ui/hooks"
import { createMemo, Show, type Component } from "solid-js"
import { createStore } from "solid-js/store"
import { useLocal } from "@/providers/models/selection"
import { modelKey, useManagedModels, type ManagedModel } from "@/providers/models/enablement"
import { popularProviders } from "@/providers/catalog/providers"
import { useLanguage } from "@/runtime/i18n/language"
import { useDialog } from "@opencode/ui/context/dialog"
import { DialogConnectProvider } from "@/providers/connect/dialog"
import { showToast } from "@/shell/notifications/toast"
import { errorMessage } from "@/shell/layout/helpers"
import { decode64 } from "@/runtime/persistence/base64"
import { consoleModelGroup, ProviderModelSections } from "@/providers/models/provider-group"
import "@/settings/settings.css"
import "@/shell/search-list.css"
import "./manage.css"

type ModelItem = ManagedModel

export const DialogManageModels: Component = () => {
  const local = useLocal()
  const language = useLanguage()
  const dialog = useDialog()
  const directory = () => decode64(local.slug())
  const managedModels = useManagedModels(directory)
  const [store, setStore] = createStore<{ collapsed: Record<string, boolean> }>({ collapsed: {} })

  const handleConnectProvider = () => {
    void dialog.show(() => <DialogConnectProvider directory={directory()} />)
  }

  const providerList = (providerID: string) => managedModels.items().filter((x) => x.provider.id === providerID)

  // Both switches write the user's choice, so every client and the models tool see the same set.
  const apply = (changes: ReadonlyArray<{ providerID: string; modelID: string; disabled: boolean }>) =>
    void managedModels.write(changes).catch((cause) =>
      showToast({
        variant: "error",
        title: language.t("common.requestFailed"),
        description: errorMessage(cause, ""),
      }),
    )

  const setProviderVisibility = (providerID: string, checked: boolean) =>
    apply(providerList(providerID).map((x) => ({ providerID: x.provider.id, modelID: x.id, disabled: !checked })))

  const setModelVisibility = (item: ModelItem, checked: boolean) =>
    apply([{ modelID: item.id, providerID: item.provider.id, disabled: !checked }])

  const list = useFilteredList<ModelItem>({
    items: () => managedModels.items(),
    key: (x) => `${x.provider.id}:${x.id}`,
    filterKeys: ["provider.name", "name", "id"],
    sortBy: (a, b) => a.name.localeCompare(b.name),
    groupBy: (x) => x.provider.id,
    sortGroupsBy: (a, b) => {
      const aRank = popularProviders.indexOf(a.category)
      const bRank = popularProviders.indexOf(b.category)
      const aPopular = aRank >= 0
      const bPopular = bRank >= 0

      if (aPopular && !bPopular) return -1

      if (!aPopular && bPopular) return 1

      if (aPopular && bPopular) return aRank - bRank

      return a.items[0].provider.name.localeCompare(b.items[0].provider.name)
    },
  })

  const managed = createMemo(() => consoleModelGroup(managedModels.items()))
  const searching = () => list.filter().length > 0
  const expanded = (key: string) => searching() || !store.collapsed[key]

  function ModelRows(props: { items: ModelItem[] }) {
    // The switch is the user's own choice; a model the server cannot use is never listed here.
    const shown = (item: ModelItem) => !item.disabled

    return (
      <div class="manage-models-rows">
        <Key each={props.items} by={modelKey}>
          {(item) => (
            <div
              class="search-list-row"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setModelVisibility(item(), !shown(item()))}
            >
              <div class="search-list-row-text">
                <span class="search-list-title">{item().name}</span>
              </div>
              <div class="search-list-trailing" onClick={(event) => event.stopPropagation()}>
                <Switch checked={shown(item())} onChange={(checked) => setModelVisibility(item(), checked)} hideLabel>
                  {item().name}
                </Switch>
              </div>
            </div>
          )}
        </Key>
      </div>
    )
  }

  return (
    <Dialog size="large" variant="settings" class="settings-manage-models-dialog search-dialog">
      <DialogHeader hideClose={true} closeLabel={language.t("common.close")}>
        <DialogTitleGroup
          title={language.t("dialog.model.manage")}
          description={language.t("dialog.model.manage.description")}
        />
        <Button variant="neutral" size="small" icon="plus" onClick={handleConnectProvider}>
          {language.t("command.provider.connect")}
        </Button>
      </DialogHeader>
      <DialogBody class="flex min-h-0 flex-1 flex-col">
        <div class="manage-models-search search-dialog-search">
          <TextInput
            type="search"
            appearance="base"
            class="!w-full self-stretch"
            leadingIcon={<Icon name="magnifying-glass" />}
            value={list.filter()}
            onInput={(event) => list.onInput(event.currentTarget.value)}
            placeholder={language.t("common.search.placeholder")}
            spellcheck={false}
            autocorrect="off"
            autocomplete="off"
            autocapitalize="off"
            autofocus
            aria-label={language.t("dialog.model.search.placeholder")}
            showClearButton={!!list.filter()}
            clearIcon="close"
            clearLabel={language.t("common.clear")}
            onClearClick={() => list.clear()}
          />
        </div>
        <GoModelStatus
          directory={directory()}
          hasModels={managedModels.items().some((item) => item.providerID === "opencode-go")}
        />
        <div data-slot="manage-models-scroll" class="relative min-h-0 flex-1">
          <div class="settings-panel settings-models">
            <Show
              when={managedModels.ready() && !list.grouped.loading}
              fallback={
                <div class="settings-models-status">
                  {language.t("common.loading")}
                  {language.t("common.loading.ellipsis")}
                </div>
              }
            >
              <Show
                when={list.flat().length > 0}
                fallback={
                  <div class="settings-models-status">
                    <span>{language.t("dialog.model.empty")}</span>
                    <Show when={list.filter()}>
                      <span class="settings-models-status-filter">&quot;{list.filter()}&quot;</span>
                    </Show>
                  </div>
                }
              >
                <ProviderModelSections
                  groups={list.grouped.latest}
                  managed={managed()}
                  expanded={expanded}
                  disabled={searching()}
                  onExpandedChange={(key, value) => setStore("collapsed", key, !value)}
                  onSetVisibility={setProviderVisibility}
                  cards
                  rows={(items) => <ModelRows items={items()} />}
                />
              </Show>
            </Show>
          </div>
        </div>
      </DialogBody>
    </Dialog>
  )
}
