import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import { type Job, type JobEvent, newJob, transition } from "../src/domain/job.ts"

const run = (...events: JobEvent[]) => {
  let job = newJob()
  const effects: string[] = []
  for (const event of events) {
    const step = transition(job, event)
    job = step.job
    effects.push(...step.effects)
  }
  return { job, effects }
}
const spawned: JobEvent = { type: "spawned" }
const waited: JobEvent = { type: "wait_elapsed" }
const exit = (exitCode: number | null): JobEvent => ({ type: "exited", exitCode })
const stop: JobEvent = { type: "stop" }

describe("job transitions (plan ch.06 table)", () => {
  it.each([
    [
      "foreground exit: completed, no notice",
      [spawned, exit(2)],
      "finished",
      { kind: "exited", exitCode: 2 },
      [],
    ],
    [
      "background exit: completed, one notice",
      [spawned, waited, exit(0)],
      "finished",
      { kind: "exited", exitCode: 0 },
      ["notify"],
    ],
    ["wait twice: background once", [spawned, waited, waited], "background", undefined, []],
    [
      "foreground stop: kill once, cancelled",
      [spawned, stop, stop, exit(null)],
      "finished",
      { kind: "cancelled", exitCode: null },
      ["kill"],
    ],
    [
      "background stop: kill, cancelled, notice",
      [spawned, waited, stop, exit(143)],
      "finished",
      { kind: "cancelled", exitCode: 143 },
      ["kill", "notify"],
    ],
    [
      "stop after exit: no-op",
      [spawned, exit(0), stop],
      "finished",
      { kind: "exited", exitCode: 0 },
      [],
    ],
    [
      "start failure",
      [{ type: "spawn_failed", message: "no shell" }],
      "finished",
      { kind: "failed_to_start", message: "no shell" },
      [],
    ],
    [
      "start failure after spawn",
      [spawned, { type: "spawn_failed", message: "bad cwd" }],
      "finished",
      { kind: "failed_to_start", message: "bad cwd" },
      [],
    ],
    [
      "start failure after the job went to the background: finished, one notice",
      [spawned, waited, { type: "spawn_failed", message: "late" }],
      "finished",
      { kind: "failed_to_start", message: "late" },
      ["notify"],
    ],
  ] as const)("%s", (_name, events, state, outcome, effects) => {
    const result = run(...events)
    expect(result.job.state).toBe(state)
    expect(result.job.outcome).toEqual(outcome)
    expect(result.effects).toEqual(effects)
  })
})

// Model-based test: any event sequence keeps the lifecycle promises of plan ch.06.
const anyEvent = fc.constantFrom<JobEvent>(spawned, waited, stop, exit(0), exit(1), exit(null), {
  type: "spawn_failed",
  message: "x",
})

describe("job lifecycle properties", () => {
  it("at most one kill, at most one notice, and only for a job the model saw as running", async () => {
    await fc.assert(
      fc.property(fc.array(anyEvent, { maxLength: 40 }), (events) => {
        const { job, effects } = run(...events)
        expect(effects.filter((e) => e === "kill").length).toBeLessThanOrEqual(1)
        expect(effects.filter((e) => e === "notify").length).toBe(
          job.state === "finished" && job.exposed ? 1 : 0,
        )
      }),
    )
  })

  it("finished is terminal: no event changes it or causes an effect", async () => {
    await fc.assert(
      fc.property(fc.array(anyEvent, { maxLength: 20 }), anyEvent, (events, next) => {
        const finished: Job = run(...events, spawned, exit(0)).job
        expect(transition(finished, next)).toEqual({ job: finished, effects: [] })
      }),
    )
  })

  it("an outcome exists exactly when the job is finished", async () => {
    await fc.assert(
      fc.property(fc.array(anyEvent, { maxLength: 40 }), (events) => {
        const { job } = run(...events)
        expect(job.outcome !== undefined).toBe(job.state === "finished")
      }),
    )
  })
})
