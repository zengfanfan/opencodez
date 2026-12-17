/** Identify the host executing this entry, independently of the connected server. */
export function pluginApp<const T extends { readonly version: string; readonly channel: string }>(app: T) {
  return { ...app, distribution: "opencodez" as const }
}

export interface App {
  /** The local host distribution. Absent on hosts without a distribution marker. */
  readonly distribution?: string
  readonly name: string
  readonly version: string
  readonly channel: string
}
