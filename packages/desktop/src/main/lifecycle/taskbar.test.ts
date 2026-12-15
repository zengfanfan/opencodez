import { expect, test } from "bun:test"
import { developmentTaskbar } from "./taskbar"

const exe = "C:\\Dev Tools\\electron.exe"
const root = "D:\\OpenCode Dev\\packages\\desktop"

test("Windows development taskbar uses the app icon and relaunches the same checkout across spaces", () => {
  expect(developmentTaskbar("win32", false, exe, root)).toEqual({
    appIconPath: "D:\\OpenCode Dev\\packages\\desktop\\resources\\icons\\icon.ico",
    relaunchCommand: '"C:\\Dev Tools\\electron.exe" "D:\\OpenCode Dev\\packages\\desktop"',
  })
})

test("packaged Windows and non-Windows development keep native taskbar defaults", () => {
  expect(developmentTaskbar("win32", true, exe, root)).toBeUndefined()
  expect(developmentTaskbar("darwin", false, exe, root)).toBeUndefined()
  expect(developmentTaskbar("linux", false, exe, root)).toBeUndefined()
})
