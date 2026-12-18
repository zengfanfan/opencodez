import os from "os"
import path from "path"

const home = os.homedir()
const data = process.env.XDG_DATA_HOME || (home ? path.join(home, ".local", "share") : undefined)
const cache = process.env.XDG_CACHE_HOME || (home ? path.join(home, ".cache") : undefined)
const config = process.env.XDG_CONFIG_HOME || (home ? path.join(home, ".config") : undefined)
const state = process.env.XDG_STATE_HOME || (home ? path.join(home, ".local", "state") : undefined)

/** The XDG base directories that root opencode's global paths. */
export function roots(app: string) {
  return {
    data: path.join(data!, app),
    cache: path.join(cache!, app),
    // Desktop redirects XDG homes to private storage. Keep editable settings and plugins
    // under the user's home, but never load them into disposable desktop test profiles.
    config:
      app === "opencode" &&
      process.env.OPENCODEZ_DESKTOP === "1" &&
      !process.env.OPENCODE_DESKTOP_TEST_ROOT &&
      process.env.OPENCODE_TEST_ONBOARDING !== "1"
        ? path.join(home, ".config", "opencodez")
        : path.join(config!, app),
    state: path.join(state!, app),
    tmp: path.join(os.tmpdir(), app),
  }
}
