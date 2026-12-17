// A user shell launched by the embedded service should see the user's original XDG
// homes. In particular, running the official CLI there must not target the fork.
export function terminalEnvironment(input?: Readonly<Record<string, string | undefined>>) {
  if (input?.OPENCODEZ_DESKTOP !== "1") return input
  const env = { ...input }
  delete env.OPENCODEZ_DESKTOP
  for (const saved of Object.keys(env)) {
    if (!/^OPENCODEZ_TERMINAL_XDG_\w+_HOME$/.test(saved)) continue
    const key = saved.slice("OPENCODEZ_TERMINAL_".length)
    if (env[saved]) env[key] = env[saved]
    else delete env[key]
    delete env[saved]
  }
  return env
}
