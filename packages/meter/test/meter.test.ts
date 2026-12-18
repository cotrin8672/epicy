import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import {
  formatMeter,
  growthP75,
  meterCompletions,
  nearCompaction,
  shouldAppend,
} from "../src/domain/meter.ts"

describe("formatMeter (plan v0.2)", () => {
  it.each([
    [
      { tokens: 54_000, contextWindow: 128_000, turn: 23, elapsedMs: 492_000 },
      "Context 42% · 8m12s · 23 turns",
    ],
    [
      { tokens: 18_000, contextWindow: 128_000, turn: 7, elapsedMs: 42_999 },
      "Context 14% · 42s · 7 turns",
    ],
    [{ tokens: null, turn: 1, elapsedMs: 0 }, "0s · 1 turns"],
    [{ tokens: 512, turn: 2, elapsedMs: 60_000 }, "Context ~512 · 1m0s · 2 turns"],
    [{ turn: 1, elapsedMs: 0, jobs: 0 }, "0s · 1 turns · Jobs 0"],
    [
      { tokens: 54_000, contextWindow: 128_000, turn: 23, elapsedMs: 492_000, jobs: 2 },
      "Context 42% · 8m12s · 23 turns · Jobs 2",
    ],
    [
      {
        tokens: 54_000,
        contextWindow: 128_000,
        turn: 23,
        elapsedMs: 492_000,
        agents: { running: 2, max: 2 },
      },
      "Context 42% · 8m12s · 23 turns · Agents 2/2",
    ],
    [
      {
        tokens: 110_000,
        contextWindow: 128_000,
        turn: 23,
        elapsedMs: 492_000,
        turnsRemaining: 3,
      },
      "Context 86% · ~3 turns remaining",
    ],
    [
      {
        tokens: 110_000,
        contextWindow: 128_000,
        turn: 23,
        elapsedMs: 1000,
        turnsRemaining: 2,
        jobs: 1,
      },
      "Context 86% · ~2 turns remaining · Jobs 1",
    ],
    [
      {
        tokens: 54_000,
        contextWindow: 128_000,
        turn: 1,
        elapsedMs: 0,
        agents: { running: 0, max: 2 },
      },
      "Context 42% · 0s · 1 turns",
    ],
    [{ turn: 1, elapsedMs: -5 }, "0s · 1 turns"],
  ])("%o", (input, expected) => {
    expect(formatMeter(input)).toBe(expected)
  })

  it("only ever contains the fixed fields and numbers", async () => {
    await fc.assert(
      fc.property(
        fc.option(fc.nat(), { nil: null }),
        fc.option(fc.nat(), { nil: undefined }),
        fc.nat(),
        fc.nat(),
        fc.option(fc.nat(), { nil: undefined }),
        (tokens, contextWindow, turn, elapsedMs, jobs) => {
          const text = formatMeter({ tokens, contextWindow, turn, elapsedMs, jobs })
          expect(text).toMatch(/^(Context (~\d+k?|\d+%) · )?(\d+m)?\d+s · \d+ turns( · Jobs \d+)?$/)
          expect(text.includes("Jobs")).toBe(jobs !== undefined)
          expect(text.includes("Context")).toBe(tokens !== null)
        },
      ),
    )
  })
})

describe("nearCompaction", () => {
  const base = {
    usedTokens: 102_400,
    windowTokens: 131_072,
    reserveTokens: 16_384,
    growth: 4096,
    compactionEnabled: true,
  }
  it("starts when headroom is within min(3G, 0.2T)", () => {
    expect(nearCompaction(base)).toBe(3) // headroom 12,288 / 4096
    expect(nearCompaction({ ...base, usedTokens: 102_399 })).toBeUndefined()
    expect(nearCompaction({ ...base, usedTokens: 90_000 })).toBeUndefined()
  })
  it("omits the estimate when compaction is off or numbers are unknown", () => {
    expect(nearCompaction({ ...base, compactionEnabled: false })).toBeUndefined()
    expect(nearCompaction({ ...base, usedTokens: null })).toBeUndefined()
    expect(nearCompaction({ ...base, windowTokens: undefined })).toBeUndefined()
    expect(nearCompaction({ ...base, usedTokens: 114_688 })).toBeUndefined()
  })
  it("respects slower growth (waits longer)", () => {
    expect(nearCompaction({ ...base, growth: 1024, usedTokens: 111_615 })).toBeUndefined()
    expect(nearCompaction({ ...base, growth: 1024, usedTokens: 111_616 })).toBe(3)
  })
})

describe("growthP75", () => {
  it.each([
    [[], 4096],
    [[5000, 6000, 7000, 0, -2000], 4096],
    [[8000, 2000, 6000, 4000], 6000],
    [[1000, 2000, 3000, 4000, 5000], 4000],
    [[100, 200, 300, 400], 1024],
  ])("%o => %i", (samples, expected) => {
    expect(growthP75(samples)).toBe(expected)
  })
})

describe("shouldAppend", () => {
  it.each([
    ["completed", 5, false, true],
    ["completed", 0, false, false],
    ["completed", 1, true, false],
    ["aborted", 1, false, false],
    ["error", 1, false, false],
  ] as const)("%s, %i results, duplicate %s => %s", (outcome, results, duplicate, expected) => {
    expect(shouldAppend(outcome, results, duplicate)).toBe(expected)
  })
})

describe("meterCompletions", () => {
  it("completes the delivery modes", () => {
    expect(meterCompletions("")?.map((item) => item.value)).toEqual(["model", "tui", "off"])
    expect(meterCompletions("m")?.map((item) => item.value)).toEqual(["model"])
    expect(meterCompletions("x")).toBeNull()
    expect(meterCompletions("tui ")).toBeNull()
  })
})
