/** Byte-level text helpers. Encodings that cannot be rewritten faithfully are refused, never converted. */

export type Eol = "lf" | "crlf" | "mixed"
export type DecodeFailure = "utf16" | "binary" | "invalid-utf8"
export type DecodeResult =
  | { ok: true; bom: boolean; text: string; eol: Eol }
  | { ok: false; reason: DecodeFailure }

const UTF8_BOM = Uint8Array.of(0xef, 0xbb, 0xbf)

/** Decode a text file, refusing UTF-16, invalid UTF-8 and binary (NUL) content. */
export function decodeText(bytes: Uint8Array): DecodeResult {
  const [b0, b1, b2] = bytes
  if ((b0 === 0xff && b1 === 0xfe) || (b0 === 0xfe && b1 === 0xff))
    return { ok: false, reason: "utf16" }
  const bom = b0 === 0xef && b1 === 0xbb && b2 === 0xbf
  let text: string
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bom ? bytes.subarray(3) : bytes,
    )
  } catch {
    return { ok: false, reason: "invalid-utf8" }
  }
  // A NUL means binary, or UTF-16 without a BOM: neither can be edited as text.
  if (text.includes("\u0000")) return { ok: false, reason: "binary" }
  return { ok: true, bom, text, eol: detectEol(text) }
}

/**
 * Bytes for a full overwrite that keep the existing file's conventions: its UTF-8 BOM, and CRLF when
 * the file used CRLF throughout. A mixed-EOL file is written as given (there is no single style).
 */
export function encodeLike(
  content: string,
  existing: { bom: boolean; eol: Eol } | undefined,
): Uint8Array {
  if (!existing) return encodeText(content, false)
  const text =
    existing.eol === "crlf" ? content.replaceAll("\r\n", "\n").replaceAll("\n", "\r\n") : content
  return encodeText(text, existing.bom)
}

export function encodeText(text: string, bom: boolean): Uint8Array {
  const body = new TextEncoder().encode(text)
  return bom ? new Uint8Array([...UTF8_BOM, ...body]) : body
}

/** "lf" or "crlf" only when every line break is that one; anything else is "mixed". */
export function detectEol(text: string): Eol {
  const crlf = text.split("\r\n").length - 1
  const rest = text.replaceAll("\r\n", "")
  if (rest.includes("\r")) return "mixed"
  const lf = rest.split("\n").length - 1
  if (crlf > 0 && lf > 0) return "mixed"
  return crlf > 0 ? "crlf" : "lf"
}
