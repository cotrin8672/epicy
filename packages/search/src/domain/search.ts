export type RgMatch = { file: string; line: number; text: string }

export type SearchDetails = {
  matches: RgMatch[]
  truncated: boolean
  countExact: boolean
  filesSeen: number
}

const PREVIEW_WIDTH = 200

/**
 * ripgrep arguments for one search. The caller passes this array to spawn, so user text never
 * reaches a shell: `-e` protects a pattern starting with "-" and `--` protects the path.
 */
export function rgArgs(input: {
  pattern: string
  path: string
  glob?: string | undefined
  perFile: number
}): string[] {
  const args = ["--json", "--max-count", String(input.perFile)]
  if (input.glob) args.push("--glob", input.glob)
  args.push("-e", input.pattern, "--", input.path)
  return args
}

/** Read one `rg --json` line. Only `match` events carry a result; everything else returns null. */
export function parseRgLine(line: string): RgMatch | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return null
  }
  if (!isRecord(parsed) || parsed.type !== "match" || !isRecord(parsed.data)) return null
  const { data } = parsed
  const file = rgText(data.path)
  const text = rgText(data.lines)
  if (file === null || text === null || typeof data.line_number !== "number") return null
  return { file, line: data.line_number, text: text.replace(/\r?\n$/, "") }
}

/**
 * Pick matches so every file appears once before any file gets a second match, keeping at most
 * `perFile` per file and `limit` in total. The order inside one file is kept.
 */
export function roundRobin(matches: readonly RgMatch[], limit: number, perFile: number): RgMatch[] {
  const byFile = new Map<string, RgMatch[]>()
  for (const match of matches) {
    const queue = byFile.get(match.file) ?? []
    if (queue.length < perFile) queue.push(match)
    byFile.set(match.file, queue)
  }
  const selected: RgMatch[] = []
  for (let round = 0; round < perFile; round++) {
    for (const queue of byFile.values()) {
      const match = queue[round]
      if (match && selected.length < limit) selected.push(match)
    }
  }
  return selected
}

/** Turn what rg emitted into the result details. A stopped run never claims an exact count. */
export function summarize(
  matches: readonly RgMatch[],
  options: { limit: number; perFile: number; stoppedEarly: boolean },
): SearchDetails {
  const selected = roundRobin(matches, options.limit, options.perFile)
  // rg --max-count skips the rest of a file that reached perFile, so its total is unknown too.
  const byFile = Map.groupBy(matches, (match) => match.file)
  const capped = [...byFile.values()].some((group) => group.length >= options.perFile)
  const countExact = !options.stoppedEarly && !capped
  return {
    matches: selected,
    truncated: !countExact || selected.length < matches.length,
    countExact,
    filesSeen: new Set(matches.map((match) => match.file)).size,
  }
}

/** Result text for the model: a header, then the matches grouped by file. */
export function formatResults({
  matches,
  truncated,
  countExact,
  filesSeen,
}: SearchDetails): string {
  if (matches.length === 0) return "No matches."
  const byFile = Map.groupBy(matches, (match) => match.file)
  const note = truncated ? (countExact ? " (truncated)" : " (more may exist)") : ""
  const files =
    byFile.size === filesSeen
      ? plural(filesSeen, "file", "files")
      : `${byFile.size} of ${filesSeen} files`
  const lines = [`${plural(matches.length, "match", "matches")} in ${files}${note}`]
  for (const [file, group] of byFile) {
    lines.push(file)
    for (const match of group) lines.push(`  ${match.line}: ${preview(match.text)}`)
  }
  return lines.join("\n")
}

const preview = (text: string) =>
  text.length > PREVIEW_WIDTH ? `${text.slice(0, PREVIEW_WIDTH)}…` : text
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** rg sends non-UTF-8 paths and lines as base64 in `bytes`. */
function rgText(value: unknown): string | null {
  if (!isRecord(value)) return null
  if (typeof value.text === "string") return value.text
  if (typeof value.bytes === "string") return Buffer.from(value.bytes, "base64").toString("utf8")
  return null
}
