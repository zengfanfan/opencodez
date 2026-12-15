import { win32 } from "node:path"

export function developmentTaskbar(
  platform: NodeJS.Platform,
  packaged: boolean,
  appId: string,
  executable: string,
  root: string,
) {
  if (platform !== "win32" || packaged) return

  // Electron registers Electron.lnk under the process AppUserModelID for Windows notifications.
  // Give windows a distinct AppUserModelID so Explorer uses our icon instead of that shortcut.
  return {
    appId: appId + ".window",
    appIconPath: win32.join(root, "resources", "icons", "icon.ico"),
    // The main process changes directory on startup, so relaunch with the absolute app path.
    relaunchCommand: '"' + executable + '" "' + root + '"',
  }
}
