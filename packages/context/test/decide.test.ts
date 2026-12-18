import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import {
  growthP75,
  planMasks,
  reclaimableTokens,
  selectTargets,
  type ToolResultSample,
} from "../src/domain/budget.ts"
import { type DecisionInput, decide } from "../src/domain/decide.ts"

// The worked example of plan ch.09: W=131072, R=16384 (T=114688), G=4096.
const input = (over: Partial<DecisionInput> = {}): DecisionInput => ({
  windowTokens: 131_072,
  reserveTokens: 16_384,
  usedTokens: 102_400,
  growth: 4096,
  reclaimable: 8192,
  keepRecentTokens: 20_000,
  leadTurns: 3,
  minSavedTurns: 2,
  compactionEnabled: true,
  compacting: false,
  appliedThisEpoch: 0,
  maxBatchesPerEpoch: 1,
  ...over,
})

describe("decide: the plan's table", () => {
  it.each([
    ["U=102399", { usedTokens: 102_399 }, "none"],
    ["U=102400, S=8191", { reclaimable: 8191 }, "insufficient"],
    ["U=102400, S=8192", {}, "candidate"],
    ["U=114688", { usedTokens: 114_688 }, "delegate"],
    ["already applied in this epoch", { appliedThisEpoch: 1 }, "none"],
  ] as const)("%s => %s", (_name, over, verdict) => {
    expect(decide(input(over)).verdict).toBe(verdict)
  })

  it("computes T, H, trigger and needed as in the plan", async () => {
    expect(decide(input())).toMatchObject({
      limit: 114_688,
      headroom: 12_288,
      trigger: 12_288,
      needed: 8192,
    })
  })

  it("waits longer when growth is slower (G=1024 starts at U=111616)", async () => {
    expect(decide(input({ growth: 1024, usedTokens: 111_615, reclaimable: 1e6 })).verdict).toBe(
      "none",
    )
    expect(decide(input({ growth: 1024, usedTokens: 111_616, reclaimable: 1e6 })).verdict).toBe(
      "candidate",
    )
  })
})

describe("decide: guards", () => {
  it.each([
    [{ usedTokens: null }, "none"],
    [{ windowTokens: undefined }, "none"],
    [{ compactionEnabled: false }, "none"],
    [{ compacting: true }, "none"],
    [{ windowTokens: 32_000 }, "delegate"],
  ] as const)("%o => %s", (over, verdict) => {
    expect(decide(input(over)).verdict).toBe(verdict)
  })
})

const arbInput = fc.record({
  windowTokens: fc.integer({ min: 0, max: 200_000 }),
  reserveTokens: fc.integer({ min: 0, max: 40_000 }),
  usedTokens: fc.option(fc.integer({ min: 0, max: 220_000 }), { nil: null }),
  growth: fc.integer({ min: 1024, max: 20_000 }),
  reclaimable: fc.integer({ min: 0, max: 120_000 }),
  keepRecentTokens: fc.integer({ min: 0, max: 40_000 }),
})

describe("decide properties", () => {
  it("more reclaimable tokens never turn a candidate into anything else", async () => {
    await fc.assert(
      fc.property(arbInput, fc.nat(50_000), (over, extra) => {
        const before = decide(input(over))
        const after = decide(input({ ...over, reclaimable: over.reclaimable + extra }))
        return before.verdict !== "candidate" || after.verdict === "candidate"
      }),
    )
  })
  it("a candidate always meets both thresholds", async () => {
    await fc.assert(
      fc.property(arbInput, (over) => {
        const d = decide(input(over))
        return (
          d.verdict !== "candidate" ||
          (d.headroom! > 0 && d.headroom! <= d.trigger! && d.reclaimable >= d.needed!)
        )
      }),
    )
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

describe("reclaimableTokens", () => {
  it("protects the current turn and the newest keepRecentTokens", async () => {
    // tokens: 1000 (age 0), 10000, 20000, 10000. The current turn (age 0) is kept; then 10000 + 20000
    // fill the 20000-token window; only the last 10000 is freed, minus a 32-token stub.
    const samples: ToolResultSample[] = [
      { tokens: 1000, age: 0, stubTokens: 32 },
      { tokens: 10_000, age: 1, stubTokens: 32 },
      { tokens: 20_000, age: 2, stubTokens: 32 },
      { tokens: 10_000, age: 3, stubTokens: 32 },
    ]
    expect(reclaimableTokens(samples, 20_000)).toBe(9968)
  })
  it("never counts a result whose stub costs more than it frees", async () => {
    expect(reclaimableTokens([{ tokens: 20, age: 5, stubTokens: 32 }], 0)).toBe(0)
  })
})

describe("decide: the numbers of plan ch.09 that the verdict table does not show", () => {
  it("leaves T, H, trigger and needed unknown when W is unknown", () => {
    expect(decide(input({ windowTokens: undefined }))).toMatchObject({
      limit: null,
      headroom: null,
      trigger: null,
      needed: null,
    })
  })
  it("leaves only the headroom unknown when U is unknown", () => {
    expect(decide(input({ usedTokens: null }))).toMatchObject({
      limit: 114_688,
      headroom: null,
      trigger: 12_288,
      needed: 8192,
    })
  })
  it("needed is the larger of minSavedTurns*G and 0.05T", () => {
    // W=1,000,000, R=0 => T=1,000,000; 0.05T = 50,000 beats 2 * 4096.
    expect(decide(input({ windowTokens: 1_000_000, reserveTokens: 0 })).needed).toBe(50_000)
  })
  it.each([
    ["T=15616 < keepRecentTokens=20000", { windowTokens: 32_000, usedTokens: 1_000 }],
    ["T=20000 == keepRecentTokens=20000", { windowTokens: 36_384, usedTokens: 1_000 }],
  ] as const)("%s => delegate", (_name, over) => {
    expect(decide(input(over)).verdict).toBe("delegate")
  })
})

describe("growthP75 sorts its samples", () => {
  it.each([
    [[4000, 3000, 2000, 1000], 3000],
    [[5000, 1000, 4000, 2000, 3000], 4000],
  ])("%o => %i", (samples, expected) => {
    expect(growthP75(samples)).toBe(expected)
  })
})

describe("reclaimableTokens: age order and the protected window", () => {
  it("protects by age, not by the order the samples arrive in", () => {
    // 40000 / 10000 / 15000 / 1000 tokens; current turn + newest 20000 protected => only age 3 freed.
    const samples: ToolResultSample[] = [
      { tokens: 40_000, age: 3, stubTokens: 32 },
      { tokens: 10_000, age: 1, stubTokens: 32 },
      { tokens: 1000, age: 0, stubTokens: 32 },
      { tokens: 15_000, age: 2, stubTokens: 32 },
    ]
    expect(reclaimableTokens(samples, 20_000)).toBe(39_968)
  })
  it("never trims the current turn, even with an empty protected window", () => {
    expect(reclaimableTokens([{ tokens: 1000, age: 0, stubTokens: 32 }], 0)).toBe(0)
  })
  it("trims once the protected window is exactly full", () => {
    expect(
      reclaimableTokens(
        [
          { tokens: 10_000, age: 0, stubTokens: 32 },
          { tokens: 4000, age: 1, stubTokens: 32 },
        ],
        10_000,
      ),
    ).toBe(3968)
  })
})

describe("planMasks (apply mode)", () => {
  it("skips protected results, subtracts the real stub size and orders duplicates first", () => {
    const samples: ToolResultSample[] = [
      {
        id: "protected",
        tokens: 10_000,
        age: 2,
        protected: true,
        stubTokens: 30,
        stubText: "p",
      },
      { id: "old", tokens: 5000, age: 3, stubTokens: 80, stubText: "old" },
      {
        id: "dup",
        tokens: 8000,
        age: 4,
        duplicate: true,
        stubTokens: 70,
        stubText: "dup",
      },
      { id: "older", tokens: 4000, age: 5, stubTokens: 80, stubText: "older" },
      { id: "tiny", tokens: 50, age: 6, stubTokens: 80, stubText: "tiny" },
    ]
    const plan = planMasks(samples, 0)
    expect(plan.saved).toBe(5000 - 80 + (8000 - 70) + (4000 - 80))
    // Duplicates first, then oldest first.
    expect(plan.targets.map((target) => target.id)).toEqual(["dup", "older", "old"])
    const first = selectTargets(plan.targets, 100)
    expect(first.saved).toBe(8000 - 70)
    expect(first.targets.map((target) => target.id)).toEqual(["dup"])
    const both = selectTargets(plan.targets, 100_000)
    expect(both.targets.map((target) => target.id)).toEqual(["dup", "older", "old"])
    expect(both.saved).toBe(8000 - 70 + (4000 - 80) + (5000 - 80))
    expect(selectTargets(plan.targets, 0)).toEqual({ targets: [], saved: 0 })
  })
})
