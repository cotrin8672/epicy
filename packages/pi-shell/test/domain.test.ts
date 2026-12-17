import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import { parseJobCommand, resolveWaitSeconds } from "../src/domain/command.ts"
import {
  BoundedLog,
  cleanOutput,
  collapseProgress,
  headWithinBytes,
  logText,
  stripAnsi,
  tailWithinBytes,
} from "../src/domain/output.ts"

const bytes = (text: string) => Buffer.byteLength(text, "utf8")

describe("output cleanup", () => {
  it.each([
    ["\u001b[31merror\u001b[0m: bad", "error: bad"],
    ["\u001b]0;title\u0007text", "text"],
    ["a\tb\nc", "a\tb\nc"],
  ])("stripAnsi(%j) = %j", (input, expected) => {
    expect(stripAnsi(input)).toBe(expected)
  })

  it.each([
    ["10%\r20%\r30%", "30%"],
    ["done\r", "done"],
    ["a\r\nb", "a\nb"],
    ["one\ntwo", "one\ntwo"],
  ])("collapseProgress(%j) = %j", (input, expected) => {
    expect(collapseProgress(input)).toBe(expected)
  })
})

describe("UTF-8 safe cuts", () => {
  it.each([
    ["あいう", 4, "あ", "う"],
    ["🙂🙂", 5, "🙂", "🙂"],
    ["abc", 0, "", ""],
  ])("%j within %i bytes", (text, max, head, tail) => {
    expect(headWithinBytes(text, max)).toBe(head)
    expect(tailWithinBytes(text, max)).toBe(tail)
  })
})

describe("BoundedLog", () => {
  const snap = (max: number, ...chunks: string[]) => {
    const log = new BoundedLog(max)
    for (const chunk of chunks) log.append(chunk)
    return log.snapshot()
  }
  it("keeps short output whole", async () => {
    expect(snap(16, "hello ", "world")).toEqual({
      head: "hello wo",
      tail: "rld",
      omittedBytes: 0,
      totalBytes: 11,
    })
  })
  it("drops the middle and counts it", async () => {
    expect(snap(8, "abcdefghij")).toEqual({
      head: "abcd",
      tail: "ghij",
      omittedBytes: 2,
      totalBytes: 10,
    })
    expect(logText(snap(8, "abcdefghij"))).toBe("abcd\n[pi-shell: 2 bytes omitted]\nghij")
  })
  it("cuts multi-byte text on code points", async () => {
    expect(snap(10, "あいうえお")).toEqual({
      head: "あ",
      tail: "お",
      omittedBytes: 9,
      totalBytes: 15,
    })
  })

  it("never keeps more than maxBytes; head is a prefix, tail a suffix, every byte accounted for", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 64 }),
        fc.array(fc.string({ unit: "binary" }), { maxLength: 30 }),
        (max, chunks) => {
          const log = new BoundedLog(max)
          for (const chunk of chunks) log.append(chunk)
          const { head, tail, omittedBytes, totalBytes } = log.snapshot()
          const all = chunks.join("")
          expect(bytes(head) + bytes(tail)).toBeLessThanOrEqual(max)
          expect(all.startsWith(head)).toBe(true)
          expect(all.endsWith(tail)).toBe(true)
          expect(totalBytes).toBe(bytes(all))
          expect(omittedBytes).toBe(totalBytes - bytes(head) - bytes(tail))
        },
      ),
    )
  })
})

describe("parseJobCommand", () => {
  it.each([
    ["pi-job wait job-3", { action: "wait", jobId: "job-3", seconds: undefined }],
    ["  pi-job wait job-3 2.5  ", { action: "wait", jobId: "job-3", seconds: 2.5 }],
    ["pi-job stop job-12", { action: "stop", jobId: "job-12" }],
  ])("%j is a management command", (command, expected) => {
    expect(parseJobCommand(command)).toEqual(expected)
  })
  it.each([
    "pi-job stop job-1 && echo done",
    "pi-job stop job-1; ls",
    "echo pi-job stop job-1",
    "pi-job stop job-1\nls",
    "pi-job stop",
    "pi-job list job-1",
    "",
  ])("%j goes to the shell", (command) => {
    expect(parseJobCommand(command)).toBeUndefined()
  })
})

describe("resolveWaitSeconds", () => {
  it("uses the call's value, else the default", async () => {
    expect(resolveWaitSeconds(undefined, 120)).toBe(120)
    expect(resolveWaitSeconds(0, 120)).toBe(0)
  })
  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])("rejects %d", (value) => {
    expect(() => resolveWaitSeconds(value, 120)).toThrow(RangeError)
  })
})

describe("BoundedLog on large logs (plan ch.06: > 32 MiB must not hang)", () => {
  it("streams 64 MiB through a 32 MiB log in linear time", async () => {
    const chunk = "あ".repeat(16 * 1024) // 48 KiB per chunk, 3-byte characters
    const log = new BoundedLog(32 * 1024 * 1024)
    for (let i = 0; i < 1400; i++) log.append(chunk) // ~65.6 MiB
    const { head, tail, omittedBytes, totalBytes } = log.snapshot()
    expect(totalBytes).toBe(1400 * 48 * 1024)
    expect(bytes(head) + bytes(tail)).toBeLessThanOrEqual(32 * 1024 * 1024)
    expect(omittedBytes).toBe(totalBytes - bytes(head) - bytes(tail))
    expect(head.at(0)).toBe("あ")
    expect(tail.at(-1)).toBe("あ")
  }, 5_000)
})

describe("output cleanup: more escape and blank-line cases", () => {
  it("strips a two-byte escape (ESC M)", () => {
    expect(stripAnsi("\u001bM")).toBe("")
  })
  it.each([
    ["a\n\nb", "a\n\nb"],
    ["\r", ""],
  ])("collapseProgress(%j) = %j", (input, expected) => {
    expect(collapseProgress(input)).toBe(expected)
  })
  it("cleanOutput strips escapes first and then collapses progress", () => {
    expect(cleanOutput("\u001b[31m10%\r20%\u001b[0m")).toBe("20%")
  })
})

describe("BoundedLog: chunks around the head boundary", () => {
  const snap = (max: number, ...chunks: string[]) => {
    const log = new BoundedLog(max)
    for (const chunk of chunks) log.append(chunk)
    return log.snapshot()
  }
  it("drops whole old chunks once the tail budget is covered", () => {
    expect(snap(8, "abcdefg", "hi", "jk")).toEqual({
      head: "abcd",
      tail: "hijk",
      omittedBytes: 3,
      totalBytes: 11,
    })
  })
  it("keeps the newest bytes of a tail that ends with a short chunk", () => {
    expect(snap(8, "abcd", "efgh", "ij")).toEqual({
      head: "abcd",
      tail: "ghij",
      omittedBytes: 2,
      totalBytes: 10,
    })
  })
  it("logText joins head and tail when nothing was omitted", () => {
    expect(logText(snap(16, "hello ", "world"))).toBe("hello world")
  })
})

describe("parseJobCommand: spacing and numbers", () => {
  it.each([
    ["pi-job  wait job-3", { action: "wait", jobId: "job-3", seconds: undefined }],
    ["pi-job wait  job-3", { action: "wait", jobId: "job-3", seconds: undefined }],
    ["pi-job wait job-3  2.5", { action: "wait", jobId: "job-3", seconds: 2.5 }],
    ["pi-job wait job-3 12", { action: "wait", jobId: "job-3", seconds: 12 }],
    ["pi-job wait job-3 2.55", { action: "wait", jobId: "job-3", seconds: 2.55 }],
    ["pi-job  stop job-12", { action: "stop", jobId: "job-12" }],
    ["pi-job stop  job-12", { action: "stop", jobId: "job-12" }],
  ])("%j is a management command", (command, expected) => {
    expect(parseJobCommand(command)).toEqual(expected)
  })
  it.each(["echo pi-job wait job-3", "pi-job wait job-3 && echo done"])(
    "%j goes to the shell",
    (command) => {
      expect(parseJobCommand(command)).toBeUndefined()
    },
  )
})
