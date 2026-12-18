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
/** UTF-8 continuation bytes look like 10xxxxxx; a cut must never land on one. */
const isContinuation = (byte: number | undefined) => byte !== undefined && (byte & 0xc0) === 0x80

/** The longest prefix of `text` within `maxBytes` UTF-8 bytes, cut on a code point. */
export function headWithinBytes(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text, "utf8")
  let end = Math.min(Math.max(maxBytes, 0), bytes.length)
  while (end > 0 && isContinuation(bytes[end])) end--
  return bytes.subarray(0, end).toString("utf8")
}

/** The longest suffix of `text` within `maxBytes` UTF-8 bytes, cut on a code point. */
export function tailWithinBytes(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text, "utf8")
  let start = Math.max(bytes.length - Math.max(maxBytes, 0), 0)
  while (start < bytes.length && isContinuation(bytes[start])) start++
  return bytes.subarray(start).toString("utf8")
}

export type LogSnapshot = { head: string; tail: string; omittedBytes: number; totalBytes: number }

/**
 * Keeps the beginning and the end of a text stream within `maxBytes` UTF-8 bytes and counts what
 * it dropped. Retained bytes never exceed the cap, a cut never splits a code point, and each append
 * costs O(chunk), so a 100 MiB build log never stalls the process.
 */
export class BoundedLog {
  private head = ""
  private headBytes = 0
  private headFull = false
  /** Recent chunks. Old ones are dropped whole; the exact cut happens once, in snapshot(). */
  private tail: { text: string; bytes: number }[] = []
  private tailBytes = 0
  private totalBytes = 0
  private readonly headBudget: number
  private readonly tailBudget: number

  constructor(maxBytes: number) {
    this.headBudget = Math.ceil(maxBytes / 2)
    this.tailBudget = Math.floor(maxBytes / 2)
  }

  append(chunk: string): void {
    const bytes = byteLength(chunk)
    this.totalBytes += bytes
    // Fill the head first; once a character does not fit, everything else goes to the tail.
    const toHead = this.headFull ? "" : headWithinBytes(chunk, this.headBudget - this.headBytes)
    this.head += toHead
    this.headBytes += byteLength(toHead)
    const rest = chunk.slice(toHead.length)
    if (!rest) return
    this.headFull = true
    this.tail.push({ text: rest, bytes: bytes - byteLength(toHead) })
    this.tailBytes += bytes - byteLength(toHead)
    while (this.tail.length > 1 && this.tailBytes - this.tail[0]!.bytes >= this.tailBudget) {
      this.tailBytes -= this.tail.shift()!.bytes
    }
  }

  snapshot(): LogSnapshot {
    const tail = tailWithinBytes(this.tail.map((chunk) => chunk.text).join(""), this.tailBudget)
    const omittedBytes = this.totalBytes - this.headBytes - byteLength(tail)
    return { head: this.head, tail, omittedBytes, totalBytes: this.totalBytes }
  }
}

/** The bounded log as text: head, an omitted-bytes marker, and tail. */
export function logText({ head, tail, omittedBytes }: LogSnapshot): string {
  return omittedBytes === 0
    ? head + tail
    : `${head}\n[pi-shell: ${omittedBytes} bytes omitted]\n${tail}`
}
