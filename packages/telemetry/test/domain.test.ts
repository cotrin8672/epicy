import { statsCompletions } from "../src/domain/commands.ts"
import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import { classifyOutcome } from "../src/domain/outcome.ts"
import type {
  ChildRecord,
  ContextRecord,
  GuardRecord,
  MaskRecord,
  TelemetryRecord,
  ToolRecord,
  UsageRecord,
  WebRecord,
} from "../src/domain/records.ts"
import { RingBuffer } from "../src/domain/ring.ts"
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
      childTokens: { input: null, output: null, cacheRead: null, cacheWrite: null },
      childStartupMs: 0,
      childOutcomes: { completed: 0, partial: 0, failed: 0, cancelled: 0, other: 0 },
      toolCalls: { total: 0, direct: 0, nested: 0 },
      toolMs: 0,
      tokens: { input: null, output: null, cacheRead: null, cacheWrite: null },
      guard: { allow: 0, ask: 0, deny: 0, direct: 0, nested: 0 },
      web: {
        ops: 0,
        searchMs: 0,
        searchOk: 0,
        searchErrors: 0,
        fetchMs: 0,
        fetchOk: 0,
        fetchErrors: 0,
        findOk: 0,
        findErrors: 0,
        cacheHits: 0,
        rateLimited: 0,
        fetchedBytes: null,
        returnedBytes: 0,
      },
      context: {
        decisions: 0,
        candidates: 0,
        masks: 0,
        shadowMasks: 0,
        saved: 0,
        compactions: 0,
        maxEstimatedError: null,
      },
    })
  })

  it("counts requests, tool calls by origin and tool time", async () => {
    const summary = summarize([
      usage(),
      tool({ durationMs: 10 }),
      tool({ origin: "nested", durationMs: 30 }),
    ])
    expect(summary).toMatchObject({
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

const base = { v: 1 as const, anonId: "a", turn: 1 }
const guardRecord = (over: Partial<GuardRecord> = {}): GuardRecord => ({
  ...base,
  kind: "guard",
  tool: "read",
  verdict: "allow",
  origin: "direct",
  ...over,
})
const webRecord = (over: Partial<WebRecord> = {}): WebRecord => ({
  ...base,
  kind: "web",
  op: "search",
  outcome: "ok",
  durationMs: 10,
  cacheHit: false,
  fetchedBytes: null,
  returnedBytes: 100,
  ...over,
})
const contextRecord = (over: Partial<ContextRecord> = {}): ContextRecord => ({
  ...base,
  kind: "context",
  verdict: "none",
  mode: "shadow",
  before: 1000,
  reclaimable: 0,
  estimatedError: null,
  ...over,
})
const maskRecord = (over: Partial<MaskRecord> = {}): MaskRecord => ({
  ...base,
  kind: "mask",
  mode: "shadow",
  before: 1000,
  saved: 500,
  reason: "trim old tool results",
  ...over,
})
const childRecord = (over: Partial<ChildRecord> = {}): ChildRecord => ({
  ...base,
  kind: "child",
  role: "explorer",
  requests: 2,
  elapsedMs: 50,
  outcome: "completed",
  ...over,
})

describe("new telemetry metrics (plan v0.2)", () => {
  it("aggregates guard verdicts and direct/nested origin", () => {
    const summary = summarize([
      guardRecord({ verdict: "allow", origin: "direct" }),
      guardRecord({ verdict: "ask", origin: "nested" }),
      guardRecord({ verdict: "deny", origin: "nested" }),
    ])
    expect(summary.guard).toEqual({ allow: 1, ask: 1, deny: 1, direct: 1, nested: 2 })
  })

  it("aggregates web latency, outcomes, cache hits, rate limits and sizes", () => {
    const summary = summarize([
      webRecord({ op: "search", durationMs: 20, returnedBytes: 100 }),
      webRecord({ op: "search", outcome: "rate_limited", durationMs: 30, returnedBytes: 0 }),
      webRecord({
        op: "fetch",
        outcome: "ok",
        fetchedBytes: 500,
        returnedBytes: 200,
        cacheHit: true,
      }),
      webRecord({ op: "fetch", outcome: "error", fetchedBytes: null, returnedBytes: 0 }),
      webRecord({ op: "find", cacheHit: true, returnedBytes: 50 }),
    ])
    expect(summary.web).toEqual({
      ops: 5,
      searchMs: 50,
      searchOk: 1,
      searchErrors: 1,
      fetchMs: 20,
      fetchOk: 1,
      fetchErrors: 1,
      findOk: 1,
      findErrors: 0,
      cacheHits: 2,
      rateLimited: 1,
      fetchedBytes: 500,
      returnedBytes: 350,
    })
  })

  it("aggregates context decisions, shadow/apply masks, savings, compaction and estimate error", () => {
    const summary = summarize([
      contextRecord({ verdict: "candidate", estimatedError: 120 }),
      contextRecord({ verdict: "none", estimatedError: 300 }),
      maskRecord({ mode: "shadow", saved: 500 }),
      maskRecord({ mode: "apply", saved: 400 }),
      { ...base, kind: "compaction", event: "start" },
      { ...base, kind: "compaction", event: "success" },
      { ...base, kind: "compaction", event: "failed" },
    ])
    expect(summary.context).toEqual({
      decisions: 2,
      candidates: 1,
      masks: 1,
      shadowMasks: 1,
      saved: 400,
      compactions: 1,
      maxEstimatedError: 300,
    })
  })

  it("keeps subagent tokens separate from parent usage", () => {
    const summary = summarize([
      usage({ input: 10, output: 5, cacheRead: null, cacheWrite: null }),
      childRecord({
        requests: 3,
        tokens: { input: 100, output: 20, cacheRead: null, cacheWrite: 7 },
      }),
    ])
    expect(summary.requests).toBe(1)
    expect(summary.childRequests).toBe(3)
    expect(summary.childOutcomes.completed).toBe(1)
    expect(summary.tokens).toEqual({ input: 10, output: 5, cacheRead: null, cacheWrite: null })
    expect(summary.childTokens).toEqual({ input: 100, output: 20, cacheRead: null, cacheWrite: 7 })
  })

  it("formats web, context and child sections with unknown or empty values", () => {
    const empty = formatSummary(
      summarize([
        webRecord({ op: "search", outcome: "error", durationMs: 5 }),
        contextRecord({ estimatedError: null }),
      ]),
    )
    expect(empty).toContain("search ok 0/err 1, avg 5 ms")
    expect(empty).toContain("find ok 0/err 0")
    expect(empty).toContain("fetched unknown bytes")
    expect(empty).toContain("max estimate error unknown")
    const childOnly = formatSummary(summarize([childRecord({ requests: 0, elapsedMs: 0 })]))
    expect(childOnly).toContain("subagents: 0 requests")
    expect(childOnly).toContain("outcomes completed 1")
  })

  it("counts other subagent outcomes and startup time", () => {
    const summary = summarize([childRecord({ outcome: "weird", startupMs: 12, elapsedMs: 30 })])
    expect(summary.childStartupMs).toBe(12)
    expect(summary.childOutcomes.other).toBe(1)
    expect(formatSummary(summary)).toContain("/other 1")
  })

  it("prints the new sections only when they have data", () => {
    const text = formatSummary(
      summarize([
        guardRecord(),
        webRecord(),
        contextRecord({ estimatedError: 12 }),
        maskRecord({ mode: "apply", saved: 50 }),
        childRecord({ tokens: { input: 1, output: 2, cacheRead: null, cacheWrite: null } }),
      ]),
    )
    expect(text).toContain("subagents: 2 requests")
    expect(text).toContain("guard: allow 1, ask 0, deny 0 (direct 1, nested 0)")
    expect(text).toContain("web: 1 ops")
    expect(text).toContain("context: 1 decisions, 0 candidates, 1 masks (0 shadow)")
  })
})

describe("RingBuffer", () => {
  it("keeps only the newest capacity items in insertion order", () => {
    const ring = new RingBuffer<number>(3)
    expect(ring.values()).toEqual([])
    for (const value of [1, 2, 3, 4, 5]) ring.push(value)
    expect(ring.length).toBe(3)
    expect(ring.values()).toEqual([3, 4, 5])
    ring.clear()
    expect(ring.values()).toEqual([])
    expect(ring.length).toBe(0)
  })
  it("never stores anything with zero capacity", () => {
    const ring = new RingBuffer<number>(0)
    ring.push(1)
    expect(ring.length).toBe(0)
    expect(ring.values()).toEqual([])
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

describe("statsCompletions", () => {
  it("offers clear only", () => {
    expect(statsCompletions("")?.map((item) => item.value)).toEqual(["clear"])
    expect(statsCompletions("cl")?.map((item) => item.value)).toEqual(["clear"])
    expect(statsCompletions("x")).toBeNull()
    expect(statsCompletions("clear ")).toBeNull()
  })
})
