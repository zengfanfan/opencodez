// Only normalize links owned by this product. The internal router uses opencode://.
export function incomingLinks(args: string[], scheme: string) {
  const prefix = scheme + "://"
  return args.filter((arg) => arg.toLowerCase().startsWith(prefix)).map((arg) => "opencode://" + arg.slice(prefix.length))
}

export function consoleReturnWindow(value: string) {
  try {
    const url = new URL(value)

    if (url.protocol !== "opencode:" || url.hostname !== "console" || url.pathname !== "/authorized") return
    const id = url.searchParams.get("window")

    if (!id || id.length > 256 || /[\u0000-\u001f\u007f]/.test(id)) return

    return id
  } catch {
    return
  }
}
