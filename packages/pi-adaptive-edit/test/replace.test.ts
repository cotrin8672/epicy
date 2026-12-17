import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import { decodeText, detectEol, encodeText } from "../src/domain/encoding.ts"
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

  it("reads a UTF-8 BOM without putting it in the text", () => {
    expect(decodeText(encodeText("hi", true))).toEqual({
      ok: true,
      bom: true,
      text: "hi",
      eol: "lf",
    })
  })

  it("versions raw bytes with sha256", () => {
    expect(versionOf(utf8("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    )
    expect(versionOf(utf8("a\n"))).not.toBe(versionOf(utf8("a\r\n")))
  })
})

describe("applyReplace", () => {
  it("keeps a CRLF file CRLF, also for new lines", () => {
    expect(text(applyReplace(utf8("alpha\r\nbeta\r\n"), "beta\n", "gamma\ndelta\n", false))).toBe(
      "alpha\r\ngamma\r\ndelta\r\n",
    )
  })
  it("keeps a UTF-8 BOM", () => {
    const result = applyReplace(encodeText("beta\n", true), "beta", "gamma", false)
    expect(result.ok && [...result.bytes]).toEqual([...encodeText("gamma\n", true)])
  })
  it("does not add a trailing newline", () => {
    expect(text(applyReplace(utf8("alpha\nbeta"), "beta", "gamma", false))).toBe("alpha\ngamma")
  })
  it("reports no match in an empty file", () => {
    expect(error(applyReplace(new Uint8Array(), "a", "b", false))).toEqual({ kind: "not-found" })
  })
  it("refuses several matches unless replace_all is set", () => {
    expect(error(applyReplace(utf8("x\nx\n"), "x", "y", false))).toEqual({
      kind: "ambiguous",
      matches: 2,
    })
    expect(text(applyReplace(utf8("x\nx\n"), "x", "y", true))).toBe("y\ny\n")
  })
  it("matches a mixed-EOL file on raw text only", () => {
    expect(error(applyReplace(utf8("a\r\nb\nc"), "a\nb", "x", false))).toEqual({
      kind: "not-found",
    })
    expect(text(applyReplace(utf8("a\r\nb\nc"), "a\r\nb", "A\r\nB", false))).toBe("A\r\nB\nc")
  })
  it("keeps $ patterns in the replacement literal", () => {
    expect(text(applyReplace(utf8("a\n"), "a", "$&$1", false))).toBe("$&$1\n")
  })
  it("refuses an empty old_string and undecodable files", () => {
    expect(error(applyReplace(utf8("a"), "", "b", false))).toEqual({ kind: "empty-old" })
    expect(error(applyReplace(Uint8Array.of(0xff, 0xfe), "a", "b", false))).toEqual({
      kind: "unsupported-encoding",
      reason: "utf16",
    })
  })
})

const line = fc.string({ unit: fc.constantFrom("a", "b", " ", "é", "$"), maxLength: 8 })
const anyText = fc.string({ unit: fc.constantFrom("a", "b", "é", "\n", "\r", " "), maxLength: 30 })
const crlfFile = fc.array(line, { minLength: 2, maxLength: 8 }).map((lines) => lines.join("\r\n"))

describe("applyReplace properties", () => {
  it("replacing a string with itself returns identical bytes", () => {
    fc.assert(
      fc.property(anyText, anyText, fc.boolean(), fc.boolean(), (content, old, all, bom) => {
        const bytes = encodeText(content, bom)
        const result = applyReplace(bytes, old, old, all)
        // Implication: a successful replacement of X by X changes nothing.
        return !result.ok || Buffer.from(result.bytes).equals(bytes)
      }),
    )
  })
  it("never leaves a lone LF in a CRLF file", () => {
    fc.assert(
      fc.property(
        crlfFile,
        anyText.filter((s) => s.length > 0),
        anyText,
        fc.boolean(),
        (content, old, next, all) => {
          const result = applyReplace(utf8(content), old, next, all)
          return !result.ok || !text(result).replaceAll("\r\n", "").includes("\n")
        },
      ),
    )
  })
})
