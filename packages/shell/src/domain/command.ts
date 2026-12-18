export type JobCommand =
  | { action: "wait"; jobId: string; seconds: number | undefined }
  | { action: "stop"; jobId: string }

// Horizontal whitespace only: a newline or any shell metacharacter makes it an ordinary command.
const WAIT = /^pi-job[ \t]+wait[ \t]+([\w-]+)(?:[ \t]+(\d+(?:\.\d+)?))?$/
const STOP = /^pi-job[ \t]+stop[ \t]+([\w-]+)$/

/** Exact `pi-job wait <jobId> [seconds]` / `pi-job stop <jobId>`; anything else goes to the shell. */
export function parseJobCommand(command: string): JobCommand | undefined {
  const text = command.trim()
  const stop = STOP.exec(text)
  if (stop) return { action: "stop", jobId: stop[1]! }
  const wait = WAIT.exec(text)
  if (wait)
    return {
      action: "wait",
      jobId: wait[1]!,
      seconds: wait[2] === undefined ? undefined : Number(wait[2]),
    }
  return undefined
}

/** Seconds to wait: the call's own `wait_s`, else the configured default. */
export function resolveWaitSeconds(waitS: number | undefined, fallback: number): number {
  const seconds = waitS ?? fallback
  if (!Number.isFinite(seconds) || seconds < 0)
    throw new RangeError(`invalid wait_s: ${seconds} (expected seconds >= 0)`)
  return seconds
}
