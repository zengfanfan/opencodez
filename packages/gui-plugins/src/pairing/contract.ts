import { Schema } from "effect"
import { Ipc } from "@opencode/plugin/gui"

/**
 * Turns on remote access and keeps this machine's display awake while another device uses it. The window asks the
 * local server for its remote address and pairing codes through its own `ServerRef`; remote access, which changes
 * the background service's settings through the CLI, and the display sleep blocker need the main process.
 */
export const Pairing = Ipc.define({
  id: "pairing",
  methods: {
    /** Main opens the default browser without exposing the ticket in this window. */
    open: {},
    devices: {
      output: Schema.Struct({
        devices: Schema.Array(
          Schema.Struct({ id: Schema.String, browser: Schema.String, lastUsed: Schema.Number, expires: Schema.Number }),
        ),
      }),
    },
    revoke: { input: Schema.String },
    lan: { output: Schema.Struct({ origin: Schema.NullOr(Schema.String) }) },
    setLan: {
      input: Schema.Union([
        Schema.Struct({ hostname: Schema.String, port: Schema.Number, cert: Schema.String, key: Schema.String }),
        Schema.Struct({ enabled: Schema.Literal(false) }),
      ]),
      output: Schema.Struct({ origin: Schema.NullOr(Schema.String) }),
    },
    /** Whether remote access is on: the background service serves an OpenTunnel address. */
    remote: { output: Schema.Boolean },
    /**
     * Turns remote access on or off, then starts the background service again. Turning it on the first time creates
     * the tunnel, which can take a minute.
     */
    setRemote: { input: Schema.Boolean },
    /** Whether main holds the display sleep blocker. */
    screenActive: { output: Schema.Boolean },
    /** Holds or releases the display sleep blocker, and remembers the choice. */
    setScreenActive: { input: Schema.Boolean },
  },
})
