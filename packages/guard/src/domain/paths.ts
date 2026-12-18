/** Path handling used by `decide`. Injected so the decision rules stay pure and testable. */
export type Paths = {
  /** Absolute, symlink-resolved path of `input`, which may be relative to `cwd`. */
  resolve(input: string, cwd: string): string
  /** Whether `child` is `parent` or inside it. Case-insensitive on Windows. */
  contains(parent: string, child: string): boolean
}

/** Drop trailing separators and fold case when the platform compares paths case-insensitively. */
export function normalizeForCompare(path: string, caseInsensitive: boolean): string {
  const trimmed = path.replace(/[\\/]+$/, "")
  return caseInsensitive ? trimmed.toLowerCase() : trimmed
}

export function containsPath(parent: string, child: string, caseInsensitive: boolean): boolean {
  const outer = normalizeForCompare(parent, caseInsensitive).replaceAll("\\", "/")
  const inner = normalizeForCompare(child, caseInsensitive).replaceAll("\\", "/")
  return inner === outer || inner.startsWith(`${outer}/`)
}
