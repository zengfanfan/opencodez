// Keep the installer, Windows shell and running application on the same product identity.
export const product = {
  name: "OpenCodeZ",
  id: "com.zengfanfan.opencodez",
  scheme: "opencodez",
  installer: "opencodez-desktop-win",
} as const
