import { fileURLToPath } from "node:url"
import { expect, it } from "vitest"
import { runChildProcess } from "../src/adapters/child.ts"
import { parseChildOutput } from "../src/domain/child.ts"

// A real child process (node + a fake pi script), so spawning, stdin, exit codes and kill are real.
const fakePi = fileURLToPath(new URL("fixtures/fake-pi.mjs", import.meta.url))

it("passes the task on stdin and collects stdout and the exit code", async () => {
  const run = await runChildProcess([fakePi, "--tools", "read"], {
    cwd: process.cwd(),
    env: { ...process.env, EPICY_SUBAGENT: "1", FAKE_EXIT: "3" },
    input: "@secrets.txt find the parser",
    signal: new AbortController().signal,
  })
  expect(run.exitCode).toBe(3)
  expect(JSON.parse(parseChildOutput(run.stdout).text)).toEqual({
    stdin: "@secrets.txt find the parser",
    args: ["--tools", "read"],
    flag: "1",
  })
})

it("kills the child when the signal aborts", async () => {
  const controller = new AbortController()
  const running = runChildProcess([fakePi, "--hang"], {
    cwd: process.cwd(),
    env: process.env,
    input: "",
    signal: controller.signal,
  })
  controller.abort()
  const run = await running
  expect(run.exitCode).not.toBe(0)
  expect(run.stdout).toBe("")
})
