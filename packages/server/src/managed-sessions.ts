import { Context, Deferred, Effect, Exit, Scope } from "effect"

type ClientKind = "tui" | "web" | "run" | "unknown"
type Client = {
  readonly kind: ClientKind
  readonly desktopProof?: string
}

type StopResult =
  | { readonly status: "busy"; readonly clients: { readonly kind: ClientKind }[] }
  | { readonly status: "stopping"; readonly terminalPid?: number }
  | { readonly status: "unknown" }

type Admission =
  | { readonly status: "admitted"; readonly release: () => void }
  | { readonly status: "stopping" }
  | { readonly status: "pending"; readonly result: Promise<StopResult> }

type TerminalOwner = { readonly pid?: number; readonly resume: () => void }

export const Service = Context.Reference<ReturnType<typeof make> | undefined>("opencode/server/ManagedSessions", {
  defaultValue: () => undefined,
})

/** Owns long-lived clients and the transition that prevents new sessions from racing an idle stop. */
export function make(instanceID: string) {
  const clients = new Map<symbol, Client>()
  const stopped = Deferred.makeUnsafe<void>()
  let prepareTerminal: (() => Promise<TerminalOwner>) | undefined
  let stopping: Extract<StopResult, { status: "stopping" }> | undefined
  let pending: Promise<StopResult> | undefined

  return {
    instanceID,
    shutdownNotice: Deferred.await(stopped),
    ready: (prepare: () => Promise<TerminalOwner>) => {
      prepareTerminal = prepare
    },
    isClosing: () => stopping !== undefined || pending !== undefined,
    admit: (client: Client): Admission => {
      if (stopping) return { status: "stopping" }
      if (pending) return { status: "pending", result: pending }
      const key = Symbol()
      clients.set(key, client)
      return { status: "admitted", release: () => clients.delete(key) }
    },
    stop: (
      mode: "idle" | "force",
      desktopProof: string,
      writeReceipt: (terminalPID?: number) => Promise<void>,
    ): Promise<StopResult> => {
      if (stopping) return Promise.resolve(stopping)
      if (pending) return pending
      if (!prepareTerminal) return Promise.resolve({ status: "unknown" })
      if (mode === "idle") {
        const others = Array.from(clients.values())
          .filter((client) => !desktopProof || client.desktopProof !== desktopProof)
          .map(({ kind }) => ({ kind }))
        if (others.length > 0) return Promise.resolve({ status: "busy", clients: others })
      }

      // Set the gate before doing any I/O. The same turn cannot both observe no clients and admit one.
      let terminal: TerminalOwner | undefined
      pending = Promise.resolve()
        .then(prepareTerminal)
        .then((prepared) => {
          terminal = prepared
          return writeReceipt(prepared.pid)
        })
        .then(
          (): StopResult => {
            stopping = { status: "stopping", terminalPid: terminal?.pid }
            pending = undefined
            Deferred.doneUnsafe(stopped, Exit.void)
            return stopping
          },
          (): StopResult => {
            pending = undefined
            terminal?.resume()
            return { status: "unknown" }
          },
        )
      return pending
    },
  }
}

export function client(headers: Readonly<Record<string, string | undefined>>): Client {
  const kind = headers["x-opencode-client-kind"]
  const proof = headers["x-opencode-desktop-instance"]
  return {
    kind: kind === "web" || kind === "tui" || kind === "run" ? kind : "unknown",
    desktopProof: proof && /^[a-f0-9]{64}$/.test(proof) ? proof : undefined,
  }
}

/** Recheck after a pending stop writes its receipt or rolls back. */
export const admit = (sessions: ReturnType<typeof make>, input: Client) =>
  Effect.uninterruptibleMask((restore) => {
    const next = (): Effect.Effect<boolean, never, Scope.Scope> =>
      Effect.suspend(() => {
        const admission = sessions.admit(input)
        if (admission.status === "stopping") return Effect.succeed(false)
        if (admission.status === "pending")
          return restore(Effect.promise(() => admission.result)).pipe(Effect.andThen(next))
        return Effect.addFinalizer(() => Effect.sync(admission.release)).pipe(Effect.as(true))
      })
    return next()
  })

export * as ManagedSessions from "./managed-sessions"
