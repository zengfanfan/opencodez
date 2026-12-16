import type { PluginInfo } from "@opencode/client"
import { Icon } from "@opencode/ui/icon"
import { Switch } from "@opencode/ui/switch"
import { Tooltip } from "@opencode/ui/tooltip"
import { Show } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"

export function ProjectPluginActions(props: {
  name: string
  state: NonNullable<PluginInfo["enablement"]>
  checked: boolean
  change: (enabled: boolean) => void
}) {
  const language = useLanguage()

  const reason = () => {
    if (!props.state.globalEnabled) return language.t("project.settings.extensions.plugins.globalDisabled")

    if (props.state.projectBlocked) return language.t("project.settings.extensions.plugins.projectBlocked")
  }

  return (
    <div class="settings-servers-actions">
      <Show when={reason()}>
        {(text) => (
          <Tooltip value={text()} triggerTabIndex={0} class="project-settings-plugin-tooltip">
            <Icon name="lock" role="img" aria-label={text()} aria-hidden="false" />
          </Tooltip>
        )}
      </Show>
      <Switch
        checked={props.checked}
        description={reason()}
        class="[&_[data-slot=switch-description]]:sr-only"
        hideLabel
        onChange={props.change}
      >
        {props.name}
      </Switch>
    </div>
  )
}
