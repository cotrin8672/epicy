import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/compat"
import { createPiHarness, type PiHarness } from "@internal/testing"
import { afterEach, expect, it } from "vitest"
import shell from "../src/index.ts"

let h: PiHarness
afterEach(async () => {
  expect(h.errors).toEqual([])
  await h.dispose()
})

const bash = (args: Record<string, string | number>) =>
  fauxAssistantMessage(fauxToolCall("bash", args))
const done = fauxAssistantMessage("done")
const bashResults = () =>
  h.session.sessionManager
    .getBranch()
    .flatMap((e) => (e.type === "message" && e.message.role === "toolResult" ? [e.message] : []))
    .map((m) => ({
      isError: m.isError,
      details: m.details as { state?: string; jobId?: string; exitCode?: number | null },
      text: m.content.map((c) => (c.type === "text" ? c.text : "")).join(""),
    }))
const notices = () =>
  h.session.sessionManager
    .getBranch()
    .filter((e) => e.type === "custom_message" && e.customType === "harness.shell.v1")

// wait_s 0 makes the wait timer fire before any child can exit, so the background path is
// deterministic without sleeping in the test. node is always available where the tests run.
const longRunning = 'node -e "setTimeout(() => {}, 30000)"'

it("completes a short command with its output and exit code, without a notice", async () => {
  h = await createPiHarness({
    extensions: [shell],
    responses: [bash({ command: "echo hi" }), done],
  })
  await h.session.prompt("go")
  expect(bashResults()).toMatchObject([
    {
      isError: false,
      details: { state: "completed", exitCode: 0 },
      text: expect.stringContaining("hi"),
    },
  ])
  expect(notices()).toHaveLength(0)
})

it("backgrounds a long command, then pi-job stop cancels it and it is announced once", async () => {
  h = await createPiHarness({
    extensions: [shell],
    responses: [bash({ command: longRunning, wait_s: 0 }), done],
  })
  await h.session.prompt("start")
  const [started] = bashResults()
  expect(started).toMatchObject({ details: { state: "running", jobId: "job-1" } })

  h.faux.appendResponses([bash({ command: "pi-job stop job-1" }), done])
  await h.session.prompt("stop it")
  expect(bashResults().at(-1)).toMatchObject({
    isError: true,
    details: { state: "cancelled", jobId: "job-1" },
  })
  expect(notices()).toHaveLength(1)
})

it("pi-job wait returns the finished result of a background job", async () => {
  h = await createPiHarness({
    extensions: [shell],
    responses: [
      bash({ command: 'node -e "setTimeout(() => console.log(42), 200)"', wait_s: 0 }),
      done,
    ],
  })
  await h.session.prompt("start")
  h.faux.appendResponses([bash({ command: "pi-job wait job-1 30" }), done])
  await h.session.prompt("wait")
  expect(bashResults().at(-1)).toMatchObject({
    details: { state: "completed", exitCode: 0 },
    text: expect.stringContaining("42"),
  })
  expect(notices()).toHaveLength(1)
})

it("rejects wait_s together with the legacy timeout, and unknown jobs", async () => {
  h = await createPiHarness({
    extensions: [shell],
    responses: [
      bash({ command: "echo hi", wait_s: 1, timeout: 5 }),
      bash({ command: "pi-job wait job-9" }),
      done,
    ],
  })
  await h.session.prompt("go")
  expect(bashResults()).toMatchObject([
    { isError: true, text: expect.stringContaining("wait_s") },
    { isError: true, text: expect.stringContaining("unknown job job-9") },
  ])
})

it("uses the shellPath setting, like Pi's own bash (regression)", async () => {
  h = await createPiHarness({
    extensions: [shell],
    settings: { shellPath: "/nonexistent/bash" },
    responses: [bash({ command: "echo hi" }), done],
  })
  await h.session.prompt("go")
  expect(bashResults()).toMatchObject([{ isError: true, details: { state: "failed_to_start" } }])
})

it("a non-zero exit is an error result, like Pi's own bash", async () => {
  h = await createPiHarness({ extensions: [shell], responses: [bash({ command: "exit 3" }), done] })
  await h.session.prompt("go")
  expect(bashResults()).toMatchObject([
    { isError: true, details: { state: "completed", exitCode: 3 } },
  ])
})
