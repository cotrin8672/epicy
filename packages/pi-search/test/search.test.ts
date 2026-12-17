import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import {
  formatResults,
  parseRgLine,
  type RgMatch,
  rgArgs,
  roundRobin,
  summarize,
} from "../src/domain/search.ts"

// Real `rg --json` output lines (ripgrep 14).
const matchLine = `{"type":"match","data":{"path":{"text":"src/a.ts"},"lines":{"text":"const needle = 1\\n"},"line_number":12,"absolute_offset":345,"submatches":[{"match":{"text":"needle"},"start":6,"end":12}]}}`
const bytesLine = `{"type":"match","data":{"path":{"text":"src/b.ts"},"lines":{"bytes":"aGVsbG8="},"line_number":3,"absolute_offset":0,"submatches":[]}}`
const otherLines = [
  `{"type":"begin","data":{"path":{"text":"src/a.ts"}}}`,
  `{"type":"context","data":{"path":{"text":"src/a.ts"},"lines":{"text":"// before\\n"},"line_number":11,"absolute_offset":300,"submatches":[]}}`,
  `{"type":"end","data":{"path":{"text":"src/a.ts"},"binary_offset":null,"stats":{"matches":1}}}`,
  "rg: regex parse error:",
  "{not json",
  "",
]

describe("parseRgLine", () => {
  it("reads a match event", async () => {
    expect(parseRgLine(matchLine)).toEqual({ file: "src/a.ts", line: 12, text: "const needle = 1" })
  })
  it("decodes base64 (non-UTF-8) lines", async () => {
    expect(parseRgLine(bytesLine)).toEqual({ file: "src/b.ts", line: 3, text: "hello" })
  })
  it.each(otherLines)("ignores %j", (line) => {
    expect(parseRgLine(line)).toBeNull()
  })
})

describe("rgArgs", () => {
  it("protects the pattern with -e and the path with --", async () => {
    expect(rgArgs({ pattern: "-foo", path: "a b", perFile: 5 })).toEqual([
      "--json",
      "--max-count",
      "5",
      "-e",
      "-foo",
      "--",
      "a b",
    ])
  })
  it("adds a glob", async () => {
    expect(rgArgs({ pattern: "日本語", path: ".", glob: "*.md", perFile: 2 })).toEqual([
      "--json",
      "--max-count",
      "2",
      "--glob",
      "*.md",
      "-e",
      "日本語",
      "--",
      ".",
    ])
  })
})

const m = (file: string, line: number): RgMatch => ({ file, line, text: `line ${line}` })
const ids = (list: RgMatch[]) => list.map((x) => `${x.file}:${x.line}`)

describe("roundRobin", () => {
  const matches = [m("a", 1), m("a", 2), m("a", 3), m("b", 10), m("c", 20), m("c", 21)]
  it("shows every file once before a second match of any file", async () => {
    expect(ids(roundRobin(matches, 10, 2))).toEqual(["a:1", "b:10", "c:20", "a:2", "c:21"])
  })
  it("stops at the limit", async () => {
    expect(ids(roundRobin(matches, 4, 2))).toEqual(["a:1", "b:10", "c:20", "a:2"])
  })
  it("drops matches past perFile", async () => {
    expect(ids(roundRobin(matches, 10, 1))).toEqual(["a:1", "b:10", "c:20"])
  })
})

const arbMatches = fc
  .array(fc.constantFrom("a", "b", "c", "d"), { maxLength: 30 })
  .map((files) => files.map((file, i) => m(file, i + 1)))
const arbLimit = fc.integer({ min: 0, max: 12 })
const arbPerFile = fc.integer({ min: 0, max: 6 })

describe("roundRobin properties", () => {
  it("respects limit and perFile", async () => {
    await fc.assert(
      fc.property(arbMatches, arbLimit, arbPerFile, (matches, limit, perFile) => {
        const picked = roundRobin(matches, limit, perFile)
        expect(picked.length).toBeLessThanOrEqual(limit)
        for (const group of Map.groupBy(picked, (x) => x.file).values())
          expect(group.length).toBeLessThanOrEqual(perFile)
      }),
    )
  })
  it("shows every file when there are no more files than the limit", async () => {
    await fc.assert(
      fc.property(arbMatches, fc.integer({ min: 1, max: 6 }), (matches, perFile) => {
        const files = new Set(matches.map((x) => x.file))
        expect(new Set(roundRobin(matches, files.size, perFile).map((x) => x.file))).toEqual(files)
      }),
    )
  })
  it("keeps the order inside a file", async () => {
    await fc.assert(
      fc.property(arbMatches, arbLimit, arbPerFile, (matches, limit, perFile) => {
        for (const group of Map.groupBy(
          roundRobin(matches, limit, perFile),
          (x) => x.file,
        ).values()) {
          expect(group.map((x) => x.line)).toEqual(
            [...group.map((x) => x.line)].sort((a, b) => a - b),
          )
        }
      }),
    )
  })
})

describe("summarize + formatResults", () => {
  it("reports a complete run exactly", async () => {
    const details = summarize([m("a.txt", 1), m("b.txt", 4), m("a.txt", 9)], {
      limit: 50,
      perFile: 5,
      stoppedEarly: false,
    })
    expect(details).toMatchObject({ truncated: false, countExact: true, filesSeen: 2 })
    expect(formatResults(details)).toBe(
      ["3 matches in 2 files", "a.txt", "  1: line 1", "  9: line 9", "b.txt", "  4: line 4"].join(
        "\n",
      ),
    )
  })
  it("never claims an exact count after stopping early", async () => {
    const details = summarize([m("a.txt", 1)], { limit: 50, perFile: 5, stoppedEarly: true })
    expect(details).toMatchObject({ truncated: true, countExact: false })
    expect(formatResults(details).split("\n")[0]).toBe("1 match in 1 file (more may exist)")
  })
  it("says how many files were left out by the limit", async () => {
    const details = summarize([m("a.txt", 1), m("b.txt", 2)], {
      limit: 1,
      perFile: 5,
      stoppedEarly: false,
    })
    expect(formatResults(details).split("\n")[0]).toBe("1 match in 1 of 2 files (truncated)")
  })
  it("reports no matches", async () => {
    expect(formatResults(summarize([], { limit: 5, perFile: 5, stoppedEarly: false }))).toBe(
      "No matches.",
    )
  })
  it("shortens a long line with an ellipsis", async () => {
    const text = formatResults(
      summarize([{ file: "a", line: 1, text: "x".repeat(250) }], {
        limit: 5,
        perFile: 5,
        stoppedEarly: false,
      }),
    )
    expect(text).toContain(`  1: ${"x".repeat(200)}…`)
  })
})

describe("countExact with rg --max-count", () => {
  it("is not exact once a file reached perFile, because rg skipped the rest of that file", async () => {
    const details = summarize([m("a", 1), m("a", 2), m("b", 3)], {
      limit: 50,
      perFile: 2,
      stoppedEarly: false,
    })
    expect(details).toMatchObject({ countExact: false, truncated: true })
  })
})
