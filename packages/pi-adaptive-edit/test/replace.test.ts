import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import { decodeText, detectEol, encodeLike, encodeText } from "../src/domain/encoding.ts"
import { applyReplace, type ReplaceResult, versionOf } from "../src/domain/replace.ts"

const utf8 = (text: string) => new TextEncoder().encode(text)
const text = (result: ReplaceResult) => {
  if (!result.ok) throw new Error(`unexpected failure: ${JSON.stringify(result.error)}`)
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(result.bytes)
}
const error = (result: ReplaceResult) => (result.ok ? undefined : result.error)

describe("encoding", () => {
  it.each([
    ["a\nb\n", "lf"],
    ["a\r\nb\r\n", "crlf"],
    ["a\r\nb\nc", "mixed"],
    ["a\rb", "mixed"],
    ["", "lf"],
  ] as const)("detectEol(%j) = %s", (input, eol) => {
    expect(detectEol(input)).toBe(eol)
  })

  it.each([
    [Uint8Array.of(0xff, 0xfe, 0x61, 0x00), "utf16"],
    [Uint8Array.of(0xfe, 0xff, 0x00, 0x61), "utf16"],
    [utf8("a\u0000b"), "binary"],
    [Uint8Array.of(0x61, 0xc3, 0x28), "invalid-utf8"],
  ] as const)("refuses %o as %s", (bytes, reason) => {
    expect(decodeText(bytes)).toEqual({ ok: false, reason })
  })

  it("reads a UTF-8 BOM without putting it in the text", async () => {
    expect(decodeText(encodeText("hi", true))).toEqual({
      ok: true,
      bom: true,
      text: "hi",
      eol: "lf",
    })
  })

  it("versions raw bytes with sha256", async () => {
    expect(versionOf(utf8("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    )
    expect(versionOf(utf8("a\n"))).not.toBe(versionOf(utf8("a\r\n")))
  })
})

describe("applyReplace", () => {
  it("keeps a CRLF file CRLF, also for new lines", async () => {
    expect(text(applyReplace(utf8("alpha\r\nbeta\r\n"), "beta\n", "gamma\ndelta\n", false))).toBe(
      "alpha\r\ngamma\r\ndelta\r\n",
    )
  })
  it("keeps a UTF-8 BOM", async () => {
    const result = applyReplace(encodeText("beta\n", true), "beta", "gamma", false)
    expect(result.ok && [...result.bytes]).toEqual([...encodeText("gamma\n", true)])
  })
  it("does not add a trailing newline", async () => {
    expect(text(applyReplace(utf8("alpha\nbeta"), "beta", "gamma", false))).toBe("alpha\ngamma")
  })
  it("reports no match in an empty file", async () => {
    expect(error(applyReplace(new Uint8Array(), "a", "b", false))).toEqual({ kind: "not-found" })
  })
  it("refuses several matches unless replace_all is set", async () => {
    expect(error(applyReplace(utf8("x\nx\n"), "x", "y", false))).toEqual({
      kind: "ambiguous",
      matches: 2,
    })
    expect(text(applyReplace(utf8("x\nx\n"), "x", "y", true))).toBe("y\ny\n")
  })
  it("matches a mixed-EOL file on raw text only", async () => {
    expect(error(applyReplace(utf8("a\r\nb\nc"), "a\nb", "x", false))).toEqual({
      kind: "not-found",
    })
    expect(text(applyReplace(utf8("a\r\nb\nc"), "a\r\nb", "A\r\nB", false))).toBe("A\r\nB\nc")
  })
  it("keeps $ patterns in the replacement literal", async () => {
    expect(text(applyReplace(utf8("a\n"), "a", "$&$1", false))).toBe("$&$1\n")
  })
  it("refuses an empty old_string and undecodable files", async () => {
    expect(error(applyReplace(utf8("a"), "", "b", false))).toEqual({ kind: "empty-old" })
    expect(error(applyReplace(Uint8Array.of(0xff, 0xfe), "a", "b", false))).toEqual({
      kind: "unsupported-encoding",
      reason: "utf16",
    })
  })
})

// `old` is always cut out of the file itself, so the replacement succeeds and the property is
// exercised on every run (a random `old` would mostly be "not found").
const line = fc.string({
  unit: fc.constantFrom("a", "b", " ", "é", "$"),
  minLength: 1,
  maxLength: 8,
})
const crlfFile = fc.array(line, { minLength: 2, maxLength: 8 }).map((lines) => lines.join("\r\n"))
const withSlice = (file: fc.Arbitrary<string>) =>
  file.chain((content) =>
    fc
      .tuple(fc.constant(content), fc.nat(content.length - 1), fc.integer({ min: 1, max: 6 }))
      .map(([c, start, len]) => ({ content: c, old: c.slice(start, start + len) })),
  )
// A slice that cuts a CRLF in half (ending in CR, or starting with LF) cannot match the
// LF-normalized text: that is by design, so such slices are not generated here.
const wholeBreaks = ({ old }: { old: string }) => !old.startsWith("\n") && !old.endsWith("\r")
const newText = fc.string({ unit: fc.constantFrom("x", "y", "\n", "\r\n", "é"), maxLength: 10 })

describe("applyReplace properties", () => {
  it("replacing a substring with itself returns identical bytes", async () => {
    await fc.assert(
      fc.property(
        withSlice(crlfFile).filter(wholeBreaks),
        fc.boolean(),
        ({ content, old }, bom) => {
          const bytes = encodeText(content, bom)
          const result = applyReplace(bytes, old, old, true)
          expect(result.ok && Buffer.from(result.bytes).equals(bytes)).toBe(true)
        },
      ),
    )
  })
  it("never leaves a lone LF in a CRLF file", async () => {
    await fc.assert(
      fc.property(
        withSlice(crlfFile).filter(({ old }) => !old.includes("\r") && !old.includes("\n")),
        newText,
        ({ content, old }, next) => {
          const result = applyReplace(utf8(content), old, next, true)
          expect(result.ok).toBe(true)
          expect(text(result).replaceAll("\r\n", "")).not.toContain("\n")
        },
      ),
    )
  })
})

describe("encodeLike (full overwrite keeps the file's conventions)", () => {
  it.each([
    ["a\nb", undefined, "a\nb"],
    ["a\nb\n", { bom: false, eol: "crlf" as const }, "a\r\nb\r\n"],
    ["a\r\nb", { bom: false, eol: "crlf" as const }, "a\r\nb"],
    ["a\nb", { bom: false, eol: "lf" as const }, "a\nb"],
    ["a\r\nb\nc", { bom: false, eol: "mixed" as const }, "a\r\nb\nc"],
  ])("%j over %o", (content, existing, expected) => {
    expect(new TextDecoder().decode(encodeLike(content, existing))).toBe(expected)
  })
  it("keeps a BOM", async () => {
    expect([...encodeLike("x", { bom: true, eol: "lf" })]).toEqual([0xef, 0xbb, 0xbf, 0x78])
  })
})
