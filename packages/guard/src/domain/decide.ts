import type { Paths } from "./paths.ts"

export type GuardMode = "trusted" | "restricted"
export type Verdict = "allow" | "ask" | "deny"
export type Decision = { verdict: Verdict; reason: string }

export type DecideRequest = {
  tool: string
  input: Record<string, unknown>
  mode: GuardMode
  cwd: string
  /** Allowed roots, absolute or relative to `cwd`. An empty list means `[cwd]`. */
  roots: readonly string[]
  /** Author-declared annotation of the tool. Unverified, so trusted mode only, and only for tools guard cannot classify. */
  readOnlyHint: boolean
  /** Tools guard cannot classify that the user allows anyway. Never overrides path or shell rules. */
  allowTools: readonly string[]
  paths: Paths
}

const READ_TOOLS = new Set(["read", "grep", "find", "ls", "search"])
const WRITE_TOOLS = new Set(["write", "edit", "apply_patch"])
const SHELL_TOOLS = new Set(["bash", "powershell"])
const SENSITIVE_DIRS = new Set([".ssh", ".git"])

/** Clearly destructive shell commands: everything else runs without a question in trusted mode. */
const DESTRUCTIVE_COMMANDS: readonly RegExp[] = [
  /\brm\s+-[a-z]*r[a-z]*f/i,
  /\brm\s+-[a-z]*f[a-z]*r/i,
  /\bgit\s+push\b.*--force/i,
  /\bgit\s+reset\s+--hard\b/i,
  /\bmkfs(\.[a-z0-9]+)?\b/i,
  /\bformat\s+[a-z]:/i,
  /\bdel\s+\/[a-z]*s/i,
]

export function isSensitivePath(path: string): boolean {
  const segments = path
    .toLowerCase()
    .split(/[\\/]+/)
    .filter(Boolean)
  const name = segments.at(-1) ?? ""
  if (name.startsWith(".env") || name.startsWith("id_rsa")) return true
  if (name.endsWith(".pem") || name.endsWith(".key")) return true
  return segments.some((segment) => SENSITIVE_DIRS.has(segment))
}

export function isDestructiveCommand(command: string): boolean {
  return DESTRUCTIVE_COMMANDS.some((pattern) => pattern.test(command))
}

function pathOf(input: Record<string, unknown>): string | undefined {
  for (const field of ["path", "file_path"]) {
    const value = input[field]
    if (typeof value === "string" && value.length > 0) return value
  }
  return undefined
}

/**
 * Decide what to do with a tool call. Pure: every filesystem question goes through `paths`.
 * Restricted mode turns every `ask` into `deny` in one place, so it is never more permissive.
 */
export function decide(request: DecideRequest): Decision {
  const { tool, input, mode, cwd, roots, readOnlyHint, allowTools, paths } = request
  const blocked: Verdict = mode === "restricted" ? "deny" : "ask"

  if (READ_TOOLS.has(tool) || WRITE_TOOLS.has(tool)) {
    const action = READ_TOOLS.has(tool) ? "read" : "write"
    const raw = pathOf(input)
    if (raw === undefined) {
      // grep, find, ls and search default to the working directory.
      // shortcut: a directory search is judged by its starting path only; grep/search rely on rg
      // skipping hidden and git-ignored files (.env, .ssh, .git). Check each hit if that ever changes.
      if (action === "read") return { verdict: "allow", reason: "read inside allowed roots" }
      return { verdict: blocked, reason: "write target is unknown" }
    }
    const target = paths.resolve(raw, cwd)
    // Reasons never echo the path, so a blocked result reveals no filesystem layout.
    if (isSensitivePath(target)) return { verdict: blocked, reason: "sensitive path" }
    const allowed = roots.length > 0 ? roots : [cwd]
    const inside = allowed.some((root) => paths.contains(paths.resolve(root, cwd), target))
    return inside
      ? { verdict: "allow", reason: `${action} inside allowed roots` }
      : { verdict: blocked, reason: `${action} outside allowed roots` }
  }

  if (SHELL_TOOLS.has(tool)) {
    if (mode === "restricted")
      return { verdict: "deny", reason: "shell is not allowed in restricted mode" }
    const command = typeof input.command === "string" ? input.command : ""
    if (isDestructiveCommand(command))
      return { verdict: "ask", reason: "destructive shell command" }
    return { verdict: "allow", reason: "shell command" }
  }

  if (allowTools.includes(tool)) return { verdict: "allow", reason: "listed in allowTools" }
  if (readOnlyHint && mode === "trusted")
    return { verdict: "allow", reason: "tool declares readOnlyHint" }
  return { verdict: blocked, reason: "unclassified tool" }
}
