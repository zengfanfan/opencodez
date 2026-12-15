import { win32 } from "node:path"

export function developmentTaskbar(platform: NodeJS.Platform, packaged: boolean, executable: string, root: string) {
  if (platform !== "win32" || packaged) return

  // Explorer can use electron.exe for the group even when the window itself has the correct icon.
  // The main process changes directory on startup, so relaunch with the absolute app path.
  return {
    appIconPath: win32.join(root, "resources", "icons", "icon.ico"),
    relaunchCommand: '"' + executable + '" "' + root + '"',
  }
}
