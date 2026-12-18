import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import {
  formatResults,
  parseRgContext,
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

describe("parseRgContext", () => {
  it("reads a context event and ignores matches", async () => {
    const context = `{"type":"context","data":{"path":{"text":"src/a.ts"},"lines":{"text":"// before\\n"},"line_number":11,"absolute_offset":300,"submatches":[]}}`
    expect(parseRgContext(context)).toEqual({ file: "src/a.ts", line: 11, text: "// before" })
    expect(parseRgContext(matchLine)).toBeNull()
    expect(parseRgContext("{nope")).toBeNull()
  })
})

describe("rgArgs", () => {
  const secrets = ["!.git", "!.env*", "!.ssh", "!*.pem", "!*.key", "!id_rsa*"].flatMap((glob) => [
    "--glob",
    glob,
  ])
  const base = [
    "--no-config",
    "--json",
    "--line-number",
    "--color=never",
    "--hidden",
    "--max-count",
  ]
  it("protects the pattern with -e and the path with --", async () => {
    expect(rgArgs({ pattern: "-foo", target: "a b", perFile: 5 })).toEqual([
      ...base,
      "5",
      ...secrets,
      "-e",
      "-foo",
      "--",
      "a b",
    ])
  })
  it("adds a glob (without a leading ./), the flags and context, and excludes secrets last", async () => {
    expect(
      rgArgs({
        pattern: "日本語",
        target: ".",
        glob: "./*.md",
        perFile: 2,
        ignoreCase: true,
        literal: true,
        context: 3,
      }),
    ).toEqual([
      ...base,
      "2",
      "--ignore-case",
      "--fixed-strings",
      "--context",
      "3",
      "--glob",
      "*.md",
      ...secrets,
      "-e",
      "日本語",
      "--",
      ".",
    ])
    expect(rgArgs({ pattern: "x", target: ".", glob: "!./gen/**", perFile: 1 })).toContain(
      "!gen/**",
    )
    expect(rgArgs({ pattern: "x", target: ".", perFile: 1, context: 0 })).not.toContain("--context")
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

describe("context lines", () => {
  const ctx = (file: string, line: number): RgMatch => ({ file, line, text: `ctx ${line}` })
  it("prints context around the selected matches with a gap marker", async () => {
    const details = summarize([m("a", 5), m("a", 20)], {
      limit: 10,
      perFile: 5,
      stoppedEarly: false,
      context: [ctx("a", 4), ctx("a", 6), ctx("a", 19), ctx("a", 21)],
      contextLines: 1,
    })
    expect(formatResults(details)).toBe(
      [
        "2 matches in 1 file",
        "a",
        "  4- ctx 4",
        "  5: line 5",
        "  6- ctx 6",
        "  --",
        "  19- ctx 19",
        "  20: line 20",
        "  21- ctx 21",
      ].join("\n"),
    )
  })
  it("shows a neighbouring match as a match and does not print a line twice", async () => {
    const details = summarize([m("a", 5), m("a", 7)], {
      limit: 10,
      perFile: 5,
      stoppedEarly: false,
      context: [ctx("a", 4), ctx("a", 6), ctx("a", 8)],
      contextLines: 1,
    })
    expect(formatResults(details).split("\n").slice(2)).toEqual([
      "  4- ctx 4",
      "  5: line 5",
      "  6- ctx 6",
      "  7: line 7",
      "  8- ctx 8",
    ])
  })
  it("skips context lines of matches the limit dropped", async () => {
    const details = summarize([m("a", 1), m("b", 50)], {
      limit: 1,
      perFile: 5,
      stoppedEarly: false,
      context: [ctx("a", 2), ctx("b", 49)],
      contextLines: 1,
    })
    expect(details.lines.map((item) => `${item.file}:${item.line}`)).toEqual(["a:1", "a:2"])
  })
})
