import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import { classifyOutcome } from "../src/domain/outcome.ts"
import type { TelemetryRecord, ToolRecord, UsageRecord } from "../src/domain/records.ts"
import { formatSummary, summarize } from "../src/domain/summary.ts"

const usage = (over: Partial<UsageRecord> = {}): UsageRecord => ({
  v: 1,
  kind: "usage",
  anonId: "a",
  turn: 1,
  input: 100,
  output: 20,
  cacheRead: 5,
  cacheWrite: 0,
  ...over,
})
const tool = (over: Partial<ToolRecord> = {}): ToolRecord => ({
  v: 1,
  kind: "tool",
  anonId: "a",
  turn: 1,
  tool: "read",
  origin: "direct",
  durationMs: 10,
  outcome: "ok",
  ...over,
})

describe("classifyOutcome", () => {
  it.each([
    [{ isError: false, ran: true, aborted: false, text: "file" }, "ok"],
    [{ isError: true, ran: true, aborted: false, text: "ENOENT" }, "error"],
    [{ isError: true, ran: false, aborted: false, text: "pi-guard: sensitive path" }, "blocked"],
    [{ isError: true, ran: false, aborted: false, text: "Tool ls not found" }, "error"],
    [
      { isError: true, ran: false, aborted: false, text: 'Validation failed for tool "read":' },
      "error",
    ],
    [{ isError: true, ran: true, aborted: true, text: "Operation aborted" }, "aborted"],
    [{ isError: true, ran: false, aborted: true, text: "" }, "aborted"],
    [{ isError: false, ran: true, aborted: true, text: "file" }, "ok"],
  ] as const)("%o => %s", (input, expected) => {
    expect(classifyOutcome(input)).toBe(expected)
  })
})

describe("summarize", () => {
  it("reports nothing for an empty session", async () => {
    expect(summarize([])).toEqual({
      requests: 0,
      childRequests: 0,
      childMs: 0,
      toolCalls: { total: 0, direct: 0, nested: 0 },
      toolMs: 0,
      tokens: { input: null, output: null, cacheRead: null, cacheWrite: null },
    })
  })

  it("counts requests, tool calls by origin and tool time", async () => {
    const summary = summarize([
      usage(),
      tool({ durationMs: 10 }),
      tool({ origin: "nested", durationMs: 30 }),
    ])
    expect(summary).toEqual({
      requests: 1,
      childRequests: 0,
      childMs: 0,
      toolCalls: { total: 2, direct: 1, nested: 1 },
      toolMs: 40,
      tokens: { input: 100, output: 20, cacheRead: 5, cacheWrite: 0 },
    })
  })

  it("sums reported tokens and keeps all-unknown sums null, not zero", async () => {
    const summary = summarize([
      usage({ input: null, output: 20, cacheWrite: null }),
      usage({ input: 30, output: null, cacheWrite: null }),
    ])
    expect(summary.tokens).toEqual({ input: 30, output: 20, cacheRead: 10, cacheWrite: null })
  })

  it("formats the four summary lines", async () => {
    const text = formatSummary(summarize([usage({ cacheWrite: null }), tool({ origin: "nested" })]))
    expect(text).toBe(
      [
        "requests: 1 (this session 1, subagents 0)",
        "tool calls: 1 (direct 0, nested 1)",
        "tool time: 10 ms",
        "tokens: input 100, output 20, cache read 5, cache write unknown",
      ].join("\n"),
    )
  })
})

const tokens = fc.option(fc.nat({ max: 10_000 }), { nil: null })
const arbRecord: fc.Arbitrary<TelemetryRecord> = fc.oneof(
  fc
    .record({ input: tokens, output: tokens, cacheRead: tokens, cacheWrite: tokens })
    .map((t) => usage(t)),
  fc
    .record({
      origin: fc.constantFrom("direct" as const, "nested" as const),
      durationMs: fc.nat({ max: 5000 }),
    })
    .map((t) => tool(t)),
)

describe("summarize properties", () => {
  it("does not depend on record order", async () => {
    await fc.assert(
      fc.property(fc.array(arbRecord, { maxLength: 20 }), (list) => {
        expect(summarize([...list].reverse())).toEqual(summarize(list))
      }),
    )
  })

  it("splits every tool call into direct or nested", async () => {
    await fc.assert(
      fc.property(fc.array(arbRecord, { maxLength: 20 }), (list) => {
        const { toolCalls } = summarize(list)
        expect(toolCalls.direct + toolCalls.nested).toBe(toolCalls.total)
        expect(toolCalls.total).toBe(list.filter((r) => r.kind === "tool").length)
      }),
    )
  })

  it("keeps a token sum null exactly when no record reported it", async () => {
    await fc.assert(
      fc.property(fc.array(arbRecord, { maxLength: 20 }), (list) => {
        const reported = list.some((r) => r.kind === "usage" && r.input !== null)
        expect(summarize(list).tokens.input === null).toBe(!reported)
      }),
    )
  })
})

describe("subagent requests (plan ch.03: parent 2 + child 3 = 5 requests)", () => {
  it("adds child requests to the parent's", () => {
    const child = {
      v: 1 as const,
      kind: "child" as const,
      anonId: "a",
      turn: 1,
      role: "explorer",
      requests: 3,
      elapsedMs: 900,
      outcome: "completed",
    }
    const summary = summarize([usage(), usage({ turn: 2 }), tool({ origin: "nested" }), child])
    expect(summary).toMatchObject({
      requests: 2,
      childRequests: 3,
      childMs: 900,
      toolCalls: { nested: 1 },
    })
    expect(formatSummary(summary).split("\n")[0]).toBe("requests: 5 (this session 2, subagents 3)")
  })
})
