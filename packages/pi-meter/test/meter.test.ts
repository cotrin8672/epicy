import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import { formatMeter, shouldAppend } from "../src/domain/meter.ts"

describe("formatMeter", () => {
  it.each([
    [
      { tokens: 54_000, contextWindow: 128_000, turn: 23, elapsedMs: 492_000, jobs: 2 },
      "[ctx ~54k/128k | turn 23 | elapsed 8m12s | jobs 2]",
    ],
    [
      { tokens: 18_000, contextWindow: 128_000, turn: 7, elapsedMs: 42_999 },
      "[ctx ~18k/128k | turn 7 | elapsed 42s]",
    ],
    [{ tokens: null, turn: 1, elapsedMs: 0 }, "[turn 1 | elapsed 0s]"],
    [{ tokens: 512, turn: 2, elapsedMs: 60_000 }, "[ctx ~512 | turn 2 | elapsed 1m0s]"],
    [{ turn: 1, elapsedMs: 0, jobs: 0 }, "[turn 1 | elapsed 0s | jobs 0]"],
    [{ turn: 1, elapsedMs: -5 }, "[turn 1 | elapsed 0s]"],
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
          expect(text).toMatch(
            /^\[(ctx ~\d+k?(\/\d+k?)? \| )?turn \d+ \| elapsed (\d+m)?\d+s( \| jobs \d+)?\]$/,
          )
          expect(text.includes("jobs")).toBe(jobs !== undefined)
          expect(text.includes("ctx")).toBe(tokens !== null)
        },
      ),
    )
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
