import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/compat"
import type { ExtensionAPI, ExtensionFactory } from "@earendil-works/pi-coding-agent"
import { type Events, scopeFrom } from "@internal/contracts"
import { comparableContexts, createPiHarness, type PiHarness } from "@internal/testing"
import { afterEach, expect, it, vi } from "vitest"
import type { TelemetryRecord } from "../src/domain/records.ts"
import telemetry from "../src/index.ts"
import { telemetryDir } from "../src/store.ts"

const SECRET = "s3cr3t-value-9f2a"
const harnesses: PiHarness[] = []
afterEach(async () => {
  for (const h of harnesses.splice(0)) {
    expect(h.errors).toEqual([])
    await h.dispose()
  }
})

async function run(extensions: ExtensionFactory[]): Promise<PiHarness> {
  const h = await createPiHarness({
    extensions,
    files: { "a.txt": "hello" },
    responses: [
      fauxAssistantMessage(fauxToolCall("read", { path: "a.txt" }, { id: "c1" })),
      fauxAssistantMessage("done"),
    ],
  })
  harnesses.push(h)
  await h.session.prompt(`read a.txt. the secret is ${SECRET}`)
  return h
}

async function readRecords(
  h: PiHarness,
): Promise<{ name: string; raw: string; records: TelemetryRecord[] }> {
  const dir = telemetryDir(h.dir)
  return vi.waitFor(async () => {
    const [name] = await readdir(dir)
    if (name === undefined) throw new Error("no telemetry file yet")
    const raw = await readFile(join(dir, name), "utf8")
    const lines = raw.split("\n").filter(Boolean)
    if (lines.length !== 3) throw new Error(`expected 3 lines, got ${lines.length}`)
    return { name, raw, records: lines.map((line) => JSON.parse(line) as TelemetryRecord) }
  })
}

it("writes one line per tool call and per model response, without prompt, path or content", async () => {
  const h = await run([telemetry])
  const { name, raw, records } = await readRecords(h)

  expect(records.filter((r) => r.kind === "tool")).toEqual([
    expect.objectContaining({
      kind: "tool",
      turn: 1,
      tool: "read",
      origin: "direct",
      outcome: "ok",
    }),
  ])
  expect(records.filter((r) => r.kind === "usage").map((r) => r.turn)).toEqual([1, 2])
  expect(new Set(records.map((r) => r.anonId)).size).toBe(1)
  expect(name).toBe(`${records[0]?.anonId}.jsonl`)
  for (const leak of [SECRET, "a.txt", "hello"]) expect(raw).not.toContain(leak)
})

it("does not change what the model receives", async () => {
  const without = await run([])
  const withTelemetry = await run([telemetry])
  expect(withTelemetry.contexts).toHaveLength(2)
  expect(comparableContexts(withTelemetry)).toEqual(comparableContexts(without))
})

it("/hstats needs no model request and /hstats clear deletes this session's file", async () => {
  const h = await run([telemetry])
  await readRecords(h)
  await h.session.prompt("/hstats")
  expect(h.contexts).toHaveLength(2)

  await h.session.prompt("/hstats clear")
  expect(await readdir(telemetryDir(h.dir))).toEqual([])
})

it("records subagent runs reported on harness.v1.child", async () => {
  const fakeSubagents = (pi: ExtensionAPI) =>
    // pi-subagents emits while its tool runs, i.e. before the turn_end flush.
    pi.on("turn_start", (_event, ctx) => {
      const child: Events["harness.v1.child"] = {
        ...scopeFrom(ctx),
        role: "explorer",
        requests: 3,
        elapsedMs: 10,
        outcome: "completed",
      }
      pi.events.emit("harness.v1.child", child)
    })
  const h = await createPiHarness({
    extensions: [telemetry, fakeSubagents],
    responses: [fauxAssistantMessage("done")],
  })
  harnesses.push(h)
  await h.session.prompt("go")
  const dir = telemetryDir(h.dir)
  const lines = await vi.waitFor(async () => {
    const [name] = await readdir(dir)
    if (!name) throw new Error("no file yet")
    const found = (await readFile(join(dir, name), "utf8"))
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as TelemetryRecord)
    if (!found.some((r) => r.kind === "child")) throw new Error("no child record yet")
    return found
  })
  expect(lines.filter((r) => r.kind === "child")).toEqual([
    expect.objectContaining({ role: "explorer", requests: 3, outcome: "completed" }),
  ])
})

it.each(["first", "last"])(
  "classifies a call blocked by another extension (loaded %s) as blocked",
  async (position) => {
    const blocker = (pi: ExtensionAPI) => pi.on("tool_call", () => ({ block: true, reason: "no" }))
    const h = await createPiHarness({
      // Guards often load before telemetry; then telemetry never sees the blocked tool_call.
      extensions: position === "first" ? [blocker, telemetry] : [telemetry, blocker],
      files: { "a.txt": "x" },
      responses: [
        fauxAssistantMessage(fauxToolCall("read", { path: "a.txt" })),
        fauxAssistantMessage("done"),
      ],
    })
    harnesses.push(h)
    await h.session.prompt("go")
    const dir = telemetryDir(h.dir)
    const tools = await vi.waitFor(async () => {
      const [name] = await readdir(dir)
      if (!name) throw new Error("no file yet")
      const found = (await readFile(join(dir, name), "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as TelemetryRecord)
      const tool = found.filter((r) => r.kind === "tool")
      if (tool.length === 0) throw new Error("no tool record yet")
      return tool
    })
    expect(tools).toEqual([
      expect.objectContaining({ tool: "read", outcome: "blocked", origin: "direct" }),
    ])
  },
)

it("pins Pi's own rejections (unknown tool, invalid arguments) as errors, not blocks", async () => {
  const h = await createPiHarness({
    extensions: [telemetry],
    responses: [
      fauxAssistantMessage([
        fauxToolCall("nope", {}, { id: "n1" }),
        fauxToolCall("read", {}, { id: "r1" }),
      ]),
      fauxAssistantMessage("done"),
    ],
  })
  harnesses.push(h)
  await h.session.prompt("go")
  const dir = telemetryDir(h.dir)
  const tools = await vi.waitFor(async () => {
    const [name] = await readdir(dir)
    if (!name) throw new Error("no file yet")
    const raw = await readFile(join(dir, name), "utf8")
    const found = raw
      .split(String.fromCharCode(10))
      .filter(Boolean)
      .map((l) => JSON.parse(l) as TelemetryRecord)
    const tool = found.filter((r) => r.kind === "tool")
    if (tool.length < 2) throw new Error("tool records missing")
    return tool
  })
  expect(tools.map((t) => t.kind === "tool" && [t.tool, t.outcome])).toEqual([
    ["nope", "error"],
    ["read", "error"],
  ])
})

it("keeps context/mask events from later compaction epochs of the same session", async () => {
  const laterEpoch = (pi: ExtensionAPI) =>
    pi.on("turn_start", (_event, ctx) => {
      const scope = scopeFrom(ctx, 2)
      pi.events.emit("harness.v1.context", {
        ...scope,
        verdict: "candidate",
        mode: "apply",
        before: 1000,
        reclaimable: 600,
        estimatedError: 12,
      })
      pi.events.emit("harness.v1.mask", {
        ...scope,
        mode: "apply",
        before: 1000,
        saved: 550,
        reason: "trim old tool results",
      })
    })
  const h = await createPiHarness({
    extensions: [telemetry, laterEpoch],
    responses: [fauxAssistantMessage("done")],
  })
  harnesses.push(h)
  await h.session.prompt("go")
  const dir = telemetryDir(h.dir)
  const records = await vi.waitFor(async () => {
    const [name] = await readdir(dir)
    if (!name) throw new Error("no file yet")
    const found = (await readFile(join(dir, name), "utf8"))
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as TelemetryRecord)
    if (!found.some((r) => r.kind === "mask")) throw new Error("no mask yet")
    return found
  })
  expect(records.find((r) => r.kind === "context")).toMatchObject({
    kind: "context",
    verdict: "candidate",
    mode: "apply",
    estimatedError: 12,
  })
  expect(records.find((r) => r.kind === "mask")).toMatchObject({
    kind: "mask",
    mode: "apply",
    saved: 550,
  })
})
