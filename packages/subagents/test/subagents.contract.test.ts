import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/compat"
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { createPiHarness, type PiHarness } from "@internal/testing"
import { Type } from "typebox"
import { afterEach, expect, it } from "vitest"
import type { RunChild } from "../src/adapters/child.ts"
import { CHILD_PROMPT } from "../src/domain/child.ts"
import subagents, { createSubagents } from "../src/index.ts"

let h: PiHarness
afterEach(async () => {
  expect(h.errors).toEqual([])
  await h.dispose()
})

// The harness temp dir is also the Pi agent dir, so this is the user-level harness.json.
const config = (over: object = {}) =>
  JSON.stringify({ plugins: { subagents: { personas: ["explorer", "reviewer"], ...over } } })
const answer = (text: string) =>
  `{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":${JSON.stringify(text)}}],"stopReason":"stop"}}`
const spawnCall = (agent: string, task: string, id?: string) =>
  fauxToolCall("spawn_subagent", { agent, task }, id ? { id } : {})
const results = () =>
  h.session.sessionManager
    .getBranch()
    .flatMap((e) => (e.type === "message" && e.message.role === "toolResult" ? [e.message] : []))
    .map((m) => ({
      isError: m.isError,
      text: m.content.map((c) => (c.type === "text" ? c.text : "")).join(""),
    }))

it("returns the child's report; the child gets only the persona's tools, the cwd and the no-recursion flag", async () => {
  const calls: Parameters<RunChild>[] = []
  const runChild: RunChild = async (...call) => (
    calls.push(call),
    { stdout: answer("summary: the parser is in src/parse.ts"), exitCode: 0 }
  )
  h = await createPiHarness({
    extensions: [createSubagents({ runChild })],
    files: { "harness.json": config() },
    responses: [
      fauxAssistantMessage(spawnCall("explorer", "find the parser")),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")

  expect(results()).toEqual([
    {
      isError: false,
      text: expect.stringMatching(
        /^explorer: completed \(1 requests, \d+ ms\)\n\nsummary: the parser is in src\/parse\.ts$/,
      ),
    },
  ])
  const [[args, options]] = calls as [Parameters<RunChild>]
  // The harness session has read, bash, edit, write active; the explorer only gets read.
  expect(args.slice(1, 7)).toEqual(["--mode", "json", "-p", "--no-session", "--tools", "read"])
  // The task goes on stdin: Pi would read an argument starting with "@" as a file attachment.
  expect(args.slice(-2)).toEqual(["--", CHILD_PROMPT])
  expect(args).not.toContain("find the parser")
  expect(args[args.indexOf("--model") + 1]).toMatch(/^faux\//)
  expect(options).toMatchObject({
    cwd: h.dir,
    input: "find the parser",
    env: { EPICY_SUBAGENT: "1" },
  })
})

it("runs at most `parallel` children at once (3 calls, parallel 2)", async () => {
  let active = 0
  let peak = 0
  const runChild: RunChild = async () => {
    peak = Math.max(peak, ++active)
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
    active--
    return { stdout: answer("ok"), exitCode: 0 }
  }
  h = await createPiHarness({
    extensions: [createSubagents({ runChild })],
    files: { "harness.json": config({ parallel: 2 }) },
    responses: [
      fauxAssistantMessage([
        spawnCall("explorer", "a", "c1"),
        spawnCall("explorer", "b", "c2"),
        spawnCall("reviewer", "c", "c3"),
      ]),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  expect(results()).toHaveLength(3)
  expect(results().every((r) => r.text.includes(": completed"))).toBe(true)
  expect(peak).toBe(2)
})

it("refuses a persona that is not enabled without starting a child, and reports a silent child as failed", async () => {
  let started = 0
  const runChild: RunChild = async () => (started++, { stdout: "", exitCode: 1 })
  h = await createPiHarness({
    extensions: [createSubagents({ runChild })],
    files: { "harness.json": config({ personas: ["reviewer"] }) },
    responses: [
      fauxAssistantMessage(spawnCall("explorer", "x")),
      fauxAssistantMessage(spawnCall("reviewer", "y")),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  expect(results()).toEqual([
    { isError: true, text: expect.stringContaining("not listed in plugins.subagents.personas") },
    { isError: false, text: expect.stringMatching(/^reviewer: failed .*\n\n\(no answer\)$/) },
  ])
  expect(started).toBe(1)
})

it("registers nothing inside a subagent (EPICY_SUBAGENT=1)", async () => {
  process.env.EPICY_SUBAGENT = "1"
  try {
    h = await createPiHarness({
      extensions: [subagents],
      files: { "harness.json": config() },
      responses: [fauxAssistantMessage("done")],
    })
    expect(h.session.getActiveToolNames()).not.toContain("spawn_subagent")
  } finally {
    delete process.env.EPICY_SUBAGENT
  }
})

it("aborting the parent stops running children and never starts the queued one", async () => {
  let started = 0
  let stopped = 0
  const runChild: RunChild = (_args, { signal }) => {
    started++
    // Once both slots are busy, the user presses Esc.
    if (started === 2) setImmediate(() => void h.session.abort())
    return new Promise((resolve) =>
      signal.addEventListener("abort", () => {
        stopped++
        resolve({ stdout: "", exitCode: 143 })
      }),
    )
  }
  h = await createPiHarness({
    extensions: [createSubagents({ runChild })],
    files: { "harness.json": config({ parallel: 2 }) },
    responses: [
      fauxAssistantMessage([
        spawnCall("explorer", "a", "c1"),
        spawnCall("explorer", "b", "c2"),
        spawnCall("reviewer", "c", "c3"),
      ]),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  await h.session.waitForIdle()
  expect({ started, stopped }).toEqual({ started: 2, stopped: 2 })
})

it("runs web_searcher outside the project and without AGENTS.md", async () => {
  const calls: Parameters<RunChild>[] = []
  const runChild: RunChild = async (...call) => (
    calls.push(call),
    { stdout: answer("ok"), exitCode: 0 }
  )
  const webTools = (pi: ExtensionAPI) => {
    for (const name of ["web_search", "web_fetch"]) {
      pi.registerTool({
        name,
        label: name,
        description: name,
        parameters: Type.Object({}),
        execute: async () => ({ content: [], details: undefined }),
      })
    }
  }
  h = await createPiHarness({
    extensions: [webTools, createSubagents({ runChild })],
    files: {
      "harness.json": config({ personas: ["web_searcher"], webTools: ["web_search", "web_fetch"] }),
    },
    responses: [
      fauxAssistantMessage(spawnCall("web_searcher", "@secrets.txt compare the specs")),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  const [[args, options]] = calls as [Parameters<RunChild>]
  expect(args[args.indexOf("--tools") + 1]).toBe("web_search,web_fetch")
  expect(args).toContain("--no-context-files")
  expect(options.cwd).not.toBe(h.dir)
  expect(options.input).toBe("@secrets.txt compare the specs")
})

it("cuts a child's answer to 16 KiB so one subagent cannot flood the parent", async () => {
  const runChild: RunChild = async () => ({ stdout: answer("x".repeat(40_000)), exitCode: 0 })
  h = await createPiHarness({
    extensions: [createSubagents({ runChild })],
    files: { "harness.json": config() },
    responses: [fauxAssistantMessage(spawnCall("explorer", "dump")), fauxAssistantMessage("done")],
  })
  await h.session.prompt("go")
  const [result] = results()
  expect(result?.text.endsWith("[truncated]")).toBe(true)
  expect(Buffer.byteLength(result?.text ?? "")).toBeLessThan(16 * 1024 + 200)
})

it("refuses a child model from another provider (no data to unintended connections)", async () => {
  let started = 0
  const runChild: RunChild = async () => (started++, { stdout: answer("ok"), exitCode: 0 })
  h = await createPiHarness({
    extensions: [createSubagents({ runChild })],
    files: { "harness.json": config() },
    responses: [
      fauxAssistantMessage(
        fauxToolCall("spawn_subagent", {
          agent: "explorer",
          task: "x",
          model: "other-provider/big-model",
        }),
      ),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  expect(results()).toEqual([
    { isError: true, text: expect.stringContaining("must use the current provider") },
  ])
  expect(started).toBe(0)
})
