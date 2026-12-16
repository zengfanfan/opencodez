import type { PluginOptions } from "./core.js"

/** An action the host shows for the focused project. */
export interface ProjectCommand {
  /** The command's id within its view. */
  readonly id: string
  /** The label shown by the host. */
  readonly label: string
  /** Also show the action in the View menu. */
  readonly menu?: "view"
}

/** The APIs provided inside a sandboxed `./gui-project` view. */
export interface ProjectView {
  /** The options for this plugin in the active Location. */
  readonly options: PluginOptions
  /**
   * Publishes a command while the view is alive.
   *
   * @param command - The command's identity and placement.
   * @param run - Called when the active view receives the command.
   * @returns Removes the contribution.
   */
  register(command: ProjectCommand, run: () => void): () => void
  /**
   * Asks the host to show a native notification while the view's project is active.
   *
   * @param title - The displayed title.
   * @param body - Optional plain-text notification details.
   * @returns Whether the desktop accepted the notification.
   */
  notify(title: string, body?: string): Promise<boolean>
}

declare global {
  interface Window {
    readonly opencodeProject?: ProjectView
  }
}

/** Use in a browser-bundled `./gui-project` entry, after the host initializes the view. */
export function projectView(): ProjectView {
  if (!window.opencodeProject) throw new Error("Project plugin API is unavailable")

  return window.opencodeProject
}
