import { expect, test } from "bun:test"
import { developmentTaskbar } from "./taskbar"

const id = "ai.opencode.desktop.dev"
const exe = "C:\\Dev Tools\\electron.exe"
const root = "D:\\OpenCode Dev\\packages\\desktop"

test("Windows dev windows avoid the notification shortcut and relaunch the same checkout across spaces", () => {
  expect(developmentTaskbar("win32", false, id, exe, root)).toEqual({
    appId: "ai.opencode.desktop.dev.window",
    appIconPath: "D:\\OpenCode Dev\\packages\\desktop\\resources\\icons\\icon.ico",
    relaunchCommand: '"C:\\Dev Tools\\electron.exe" "D:\\OpenCode Dev\\packages\\desktop"',
  })
})

test("packaged Windows and non-Windows development keep native taskbar defaults", () => {
  expect(developmentTaskbar("win32", true, id, exe, root)).toBeUndefined()
  expect(developmentTaskbar("darwin", false, id, exe, root)).toBeUndefined()
  expect(developmentTaskbar("linux", false, id, exe, root)).toBeUndefined()
})
