import { createHash } from "node:crypto"
import { decodeText, type DecodeFailure, encodeText } from "./encoding.ts"

export type ReplaceError =
  | { kind: "unsupported-encoding"; reason: DecodeFailure }
  | { kind: "empty-old" }
  | { kind: "not-found" }
  | { kind: "ambiguous"; matches: number }

export type ReplaceResult =
  | { ok: true; bytes: Uint8Array; matches: number }
  | { ok: false; error: ReplaceError }

/** Content version of a file: sha256 of its raw bytes. */
export function versionOf(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex")
}

/**
 * Replace `oldText` with `newText` in the bytes of a text file. Matching happens on LF-normalized
 * text and is written back with the file's own line ending, so a CRLF file stays CRLF. A UTF-8 BOM
 * is kept. A file with mixed line endings matches its raw text only.
 */
export function applyReplace(
  bytes: Uint8Array,
  oldText: string,
  newText: string,
  replaceAll: boolean,
): ReplaceResult {
  const decoded = decodeText(bytes)
  if (!decoded.ok)
    return { ok: false, error: { kind: "unsupported-encoding", reason: decoded.reason } }
  if (oldText === "") return { ok: false, error: { kind: "empty-old" } }

  const toLf = (s: string) => (decoded.eol === "mixed" ? s : s.replaceAll("\r\n", "\n"))
  const text = toLf(decoded.text)
  const needle = toLf(oldText)
  const parts = text.split(needle)
  const matches = parts.length - 1
  if (matches === 0) return { ok: false, error: { kind: "not-found" } }
  if (matches > 1 && !replaceAll) return { ok: false, error: { kind: "ambiguous", matches } }

  // split/join keeps the replacement literal; String.replace would expand "$&" and friends.
  const next = parts.join(toLf(newText))
  const out = decoded.eol === "crlf" ? next.replaceAll("\n", "\r\n") : next
  return { ok: true, bytes: encodeText(out, decoded.bom), matches }
}
