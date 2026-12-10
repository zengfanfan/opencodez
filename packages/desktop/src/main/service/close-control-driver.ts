import type { ControlRegistration, LocalStopResult, StopMode } from "@opencode/client/service-control"

type Target = { readonly id: string; readonly pid: number; readonly token: string }

type Progress =
  | { readonly status: "requested"; readonly target: Target }
  | { readonly status: "stopping"; readonly target: Target; readonly terminalPid?: number }

const whenStarting = 3_000

const whenStopping = 10_000

const pollEvery = 50

const wait = () => new Promise<void>((resolve) => setTimeout(resolve, pollEvery))

const stopped = { status: "stopped" } as const

const unknown = { status: "unknown" } as const

const pending = { status: "pending" } as const

export function createCloseControl(input: {
  readonly read: () => Promise<ControlRegistration>
  readonly starting: (owner?: number) => boolean
  readonly request: (target: Target, mode: StopMode) => Promise<LocalStopResult>
  readonly receipt: (id: string) => Promise<{ terminalPid?: number } | undefined>
  readonly exited: (pid: number) => boolean
}) {
  let progress: Progress | undefined

  const finish = async (stop: Extract<Progress, { status: "stopping" }>) => {
    const deadline = Date.now() + whenStopping

    while (Date.now() < deadline) {
      if (
        input.exited(stop.target.pid) &&
        (stop.terminalPid === undefined || input.exited(stop.terminalPid)) &&
        !input.starting()
      ) {
        progress = undefined

        return stopped
      }

      await wait()
    }

    return pending
  }

  return {
    async stop(mode: StopMode) {
      if (progress?.status === "stopping") return finish(progress)

      if (progress) {
        const receipt = await input.receipt(progress.target.id)

        if (receipt) {
          progress = { status: "stopping", target: progress.target, ...receipt }

          return finish(progress)
        }
      }

      const deadline = Date.now() + whenStarting
      let registration = await input.read()

      while (input.starting("pid" in registration ? registration.pid : undefined)) {
        if (Date.now() >= deadline) return progress ? pending : unknown
        await wait()
        registration = await input.read()
      }

      if (progress && (registration.status !== "ready" || registration.id !== progress.target.id)) return pending

      if (registration.status === "missing") return stopped

      if (registration.status === "legacy") return input.exited(registration.pid) ? stopped : unknown

      if (registration.status !== "ready") return unknown

      // Pin the target across retries, including a timeout after the service might have accepted the request.
      const result = await input.request(registration, mode)

      if (result.status === "busy") {
        progress = undefined

        return result
      }

      if (result.status === "uncertain") {
        progress = { status: "requested", target: registration }

        return pending
      }

      if (result.status === "unknown") return progress ? pending : unknown
      progress = { status: "stopping", target: registration, terminalPid: result.terminalPid }

      return finish(progress)
    },
  }
}
