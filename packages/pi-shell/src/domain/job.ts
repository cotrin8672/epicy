/**
 * Job state machine (plan ch.06):
 * starting -> foreground -> background -> finished, and stopping, entered once by `stop`.
 * `finished` is terminal, and a job that was handed to the model as running is announced once.
 */

export type JobState = "starting" | "foreground" | "background" | "stopping" | "finished"

export type JobOutcome =
  | { kind: "exited"; exitCode: number | null }
  | { kind: "cancelled"; exitCode: number | null }
  | { kind: "failed_to_start"; message: string }

export type Job = {
  readonly state: JobState
  /** The model was told this job is running in the background. */
  readonly exposed: boolean
  readonly outcome: JobOutcome | undefined
}

/** What the caller must do after a transition. */
export type JobEffect = "kill" | "notify"

export type JobEvent =
  | { type: "spawned" }
  | { type: "spawn_failed"; message: string }
  | { type: "wait_elapsed" }
  | { type: "exited"; exitCode: number | null }
  | { type: "stop" }

export const newJob = (): Job => ({ state: "starting", exposed: false, outcome: undefined })

export const isRunning = (state: JobState) => state !== "finished"

/**
 * Apply one event. An event that does not fit the current state returns the same job with no
 * effects, so a finished job stays final and a second stop never kills twice.
 */
export function transition(job: Job, event: JobEvent): { job: Job; effects: JobEffect[] } {
  const same = { job, effects: [] }
  const finish = (outcome: JobOutcome) => ({
    job: { ...job, state: "finished" as const, outcome },
    effects: job.exposed ? (["notify"] as JobEffect[]) : [],
  })
  const stop = () => ({
    job: { ...job, state: "stopping" as const },
    effects: ["kill"] as JobEffect[],
  })

  switch (job.state) {
    case "starting":
      if (event.type === "spawned") return { job: { ...job, state: "foreground" }, effects: [] }
      if (event.type === "spawn_failed")
        return finish({ kind: "failed_to_start", message: event.message })
      if (event.type === "stop") return stop()
      return same
    case "foreground":
      // Pi's shell backend reports start failures as a rejected exec promise, i.e. after spawn.
      if (event.type === "spawn_failed")
        return finish({ kind: "failed_to_start", message: event.message })
      if (event.type === "wait_elapsed")
        return { job: { ...job, state: "background", exposed: true }, effects: [] }
      if (event.type === "exited") return finish({ kind: "exited", exitCode: event.exitCode })
      if (event.type === "stop") return stop()
      return same
    case "background":
      // A start failure can arrive late, after the wait already handed the job to the model.
      if (event.type === "spawn_failed")
        return finish({ kind: "failed_to_start", message: event.message })
      if (event.type === "exited") return finish({ kind: "exited", exitCode: event.exitCode })
      if (event.type === "stop") return stop()
      return same
    case "stopping":
      if (event.type === "exited") return finish({ kind: "cancelled", exitCode: event.exitCode })
      return same
    case "finished":
      return same
  }
}
