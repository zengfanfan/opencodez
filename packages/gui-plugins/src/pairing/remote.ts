/**
 * The origin another device opens to reach this machine from anywhere, or undefined while the server advertises none.
 * The server itself listens over plain HTTP, so the HTTPS address among its URLs is its remote access tunnel.
 */
export function remoteAddress(urls: readonly string[]) {
  return urls.map((value) => URL.parse(value)).find((url) => url?.protocol === "https:")?.origin
}

/** Never put a LAN address or an external origin into a link labeled as local. */
export function localAddress(value: string | undefined) {
  const url = value && URL.parse(value)

  if (!url || url.protocol !== "http:" || url.username || url.password) return

  if (["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)) return url.origin
}
