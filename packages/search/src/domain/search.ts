export type RgMatch = { file: string; line: number; text: string }

/** One printed line: a match (`:`) or a context line (`-`). */
export type ShownLine = RgMatch & { match: boolean }

export type SearchDetails = {
  matches: RgMatch[]
  /** What is printed: the selected matches plus their context lines, in file/line order. */
  lines: ShownLine[]
  truncated: boolean
  countExact: boolean
  filesSeen: number
}

/** Paths and names that must never be searched: they mirror Guard's sensitive paths. */
export const SECRET_GLOBS = ["!.git", "!.env*", "!.ssh", "!*.pem", "!*.key", "!id_rsa*"]

const PREVIEW_WIDTH = 200

/**
 * ripgrep arguments for one search. The caller passes this array to spawn, so user text never
 * reaches a shell: `-e` protects a pattern starting with "-" and `--` protects the path.
 * Hidden files are searched (like Pi's grep) except `.git` and secrets; the exclusions come last
 * so no user glob can re-include them.
 */
export function rgArgs(input: {
  pattern: string
  target: string
  glob?: string | undefined
  perFile: number
  ignoreCase?: boolean | undefined
  literal?: boolean | undefined
  context?: number | undefined
}): string[] {
  const args = [
    "--no-config",
    "--json",
    "--line-number",
    "--color=never",
    "--hidden",
    "--max-count",
    String(input.perFile),
  ]
  if (input.ignoreCase) args.push("--ignore-case")
  if (input.literal) args.push("--fixed-strings")
  if (input.context && input.context > 0) args.push("--context", String(input.context))
  // rg never matches a leading "./", and "!" negates.
  if (input.glob) args.push("--glob", input.glob.replace(/^(!?)(?:\.\/)+/, "$1"))
  for (const glob of SECRET_GLOBS) args.push("--glob", glob)
  args.push("-e", input.pattern, "--", input.target)
  return args
}

/** Read one `rg --json` line. Only `match` events carry a match; everything else returns null. */
export function parseRgLine(line: string): RgMatch | null {
  return parseEvent(line, "match")
}

/** Read one `rg --json` line as a context line (`--context`), or null. */
export function parseRgContext(line: string): RgMatch | null {
  return parseEvent(line, "context")
}

function parseEvent(line: string, type: "match" | "context"): RgMatch | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return null
  }
  if (!isRecord(parsed) || parsed.type !== type || !isRecord(parsed.data)) return null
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
  options: {
    limit: number
    perFile: number
    stoppedEarly: boolean
    /** Context lines rg printed around the matches, and how many it was asked for. */
    context?: readonly RgMatch[]
    contextLines?: number
  },
): SearchDetails {
  const selected = roundRobin(matches, options.limit, options.perFile)
  // rg --max-count skips the rest of a file that reached perFile, so its total is unknown too.
  const byFile = Map.groupBy(matches, (match) => match.file)
  const capped = [...byFile.values()].some((group) => group.length >= options.perFile)
  const countExact = !options.stoppedEarly && !capped
  return {
    matches: selected,
    lines: shownLines(selected, matches, options.context ?? [], options.contextLines ?? 0),
    truncated: !countExact || selected.length < matches.length,
    countExact,
    filesSeen: new Set(matches.map((match) => match.file)).size,
  }
}

/** The selected matches and every known line within `radius` of one, sorted per file. */
function shownLines(
  selected: readonly RgMatch[],
  allMatches: readonly RgMatch[],
  context: readonly RgMatch[],
  radius: number,
): ShownLine[] {
  const byPosition = (a: RgMatch, b: RgMatch) =>
    a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1
  if (radius <= 0) return selected.map((match) => ({ ...match, match: true })).sort(byPosition)
  const known = new Map<string, ShownLine>()
  const key = (item: RgMatch) => `${item.file}\0${item.line}`
  for (const item of context) known.set(key(item), { ...item, match: false })
  for (const item of allMatches) known.set(key(item), { ...item, match: true })
  const shown = new Map<string, ShownLine>()
  for (const match of selected) {
    for (let line = match.line - radius; line <= match.line + radius; line++) {
      const item = known.get(`${match.file}\0${line}`)
      if (item) shown.set(key(item), item)
    }
  }
  return [...shown.values()].sort(byPosition)
}

/** Result text for the model: a header, then the matches grouped by file. */
export function formatResults({
  matches,
  lines: shown,
  truncated,
  countExact,
  filesSeen,
}: SearchDetails): string {
  if (matches.length === 0) return "No matches."
  const byFile = Map.groupBy(shown, (item) => item.file)
  const note = truncated ? (countExact ? " (truncated)" : " (more may exist)") : ""
  const matchFiles = new Set(matches.map((match) => match.file)).size
  const files =
    matchFiles === filesSeen
      ? plural(filesSeen, "file", "files")
      : `${matchFiles} of ${filesSeen} files`
  const lines = [`${plural(matches.length, "match", "matches")} in ${files}${note}`]
  for (const [file, group] of byFile) {
    lines.push(file)
    let previous: number | undefined
    const hasContext = group.some((item) => !item.match)
    for (const item of group) {
      if (hasContext && previous !== undefined && item.line > previous + 1) lines.push("  --")
      lines.push(`  ${item.line}${item.match ? ":" : "-"} ${preview(item.text)}`)
      previous = item.line
    }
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
