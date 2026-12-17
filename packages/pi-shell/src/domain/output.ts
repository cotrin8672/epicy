/** Pure text helpers for shell output: ANSI stripping, CR progress collapsing, a byte-bounded log. */

// CSI sequences, OSC sequences, and two-byte escapes. Matching control characters is the point here.
const ANSI_PATTERN =
  // oxlint-disable-next-line no-control-regex
  /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g

export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, "")
}

// shortcut: a carriage-return line keeps only its last segment instead of emulating cursor
// overwrite, so `abc\r12` reads as `12`; upgrade if partial overwrites ever matter.
/** Collapse `\r` progress updates: each line keeps the text written after its last return. */
export function collapseProgress(text: string): string {
  return text
    .replaceAll("\r\n", "\n")
    .split("\n")
    .map((line) => line.split("\r").filter(Boolean).at(-1) ?? "")
    .join("\n")
}

export function cleanOutput(text: string): string {
  return collapseProgress(stripAnsi(text))
}

const byteLength = (text: string) => Buffer.byteLength(text, "utf8")

/** The longest prefix of `text` within `maxBytes` UTF-8 bytes, cut on a code point. */
export function headWithinBytes(text: string, maxBytes: number): string {
  let bytes = 0
  let end = 0
  for (const char of text) {
    bytes += byteLength(char)
    if (bytes > maxBytes) break
    end += char.length
  }
  return text.slice(0, end)
}

/** The longest suffix of `text` within `maxBytes` UTF-8 bytes, cut on a code point. */
export function tailWithinBytes(text: string, maxBytes: number): string {
  const chars = [...text]
  let bytes = 0
  let start = chars.length
  while (start > 0 && bytes + byteLength(chars[start - 1]!) <= maxBytes)
    bytes += byteLength(chars[--start]!)
  return chars.slice(start).join("")
}

export type LogSnapshot = { head: string; tail: string; omittedBytes: number; totalBytes: number }

/**
 * Keeps the beginning and the end of a text stream within `maxBytes` UTF-8 bytes and counts what
 * it dropped. Retained bytes never exceed the cap and a cut never splits a code point.
 */
export class BoundedLog {
  private head = ""
  private headFull = false
  private tail = ""
  private totalBytes = 0
  private readonly headBudget: number
  private readonly tailBudget: number

  constructor(maxBytes: number) {
    this.headBudget = Math.ceil(maxBytes / 2)
    this.tailBudget = Math.floor(maxBytes / 2)
  }

  append(chunk: string): void {
    this.totalBytes += byteLength(chunk)
    // Fill the head first; once a character does not fit, everything else goes to the tail.
    const toHead = this.headFull
      ? ""
      : headWithinBytes(chunk, this.headBudget - byteLength(this.head))
    this.head += toHead
    const rest = chunk.slice(toHead.length)
    if (rest) this.headFull = true
    // shortcut: the tail is re-cut on every append (O(tail) per chunk); fine for logs up to tens of MiB.
    if (rest) this.tail = tailWithinBytes(this.tail + rest, this.tailBudget)
  }

  snapshot(): LogSnapshot {
    const kept = byteLength(this.head) + byteLength(this.tail)
    return {
      head: this.head,
      tail: this.tail,
      omittedBytes: this.totalBytes - kept,
      totalBytes: this.totalBytes,
    }
  }
}

/** The bounded log as text: head, an omitted-bytes marker, and tail. */
export function logText({ head, tail, omittedBytes }: LogSnapshot): string {
  return omittedBytes === 0
    ? head + tail
    : `${head}\n[pi-shell: ${omittedBytes} bytes omitted]\n${tail}`
}
