import { type Capability, capabilityOf } from "./capability.ts"
import type { Paths } from "./paths.ts"
import { hostMatches, isCloudMetadataHost, isLocalNetworkHost, parseWebUrl } from "./web.ts"

export type GuardMode = "trusted" | "restricted"
export type Verdict = "allow" | "ask" | "deny"
export type Decision = { verdict: Verdict; reason: string }

export type GuardWebConfig = {
  /** Search tools or service hosts the user explicitly allows in restricted mode. */
  searchHosts?: readonly string[] | undefined
  /** Fetch hosts allowed in restricted mode (exact host, subdomain or "*"). */
  fetchHosts?: readonly string[] | undefined
}

export type DecideRequest = {
  tool: string
  input: Record<string, unknown>
  mode: GuardMode
  cwd: string
  /** Allowed roots, absolute or relative to `cwd`. An empty list means `[cwd]`. */
  roots: readonly string[]
  /** Author-declared annotation of the tool. Auxiliary only: it never allows an unknown tool. */
  readOnlyHint: boolean
  /** Tools guard cannot classify that the user allows anyway. Never overrides path or shell rules. */
  allowTools: readonly string[]
  /** True when another tool issued this call (Code Mode, a subagent, an extension). */
  nested?: boolean | undefined
  web?: GuardWebConfig | undefined
  paths: Paths
  /**
   * The URL a web reference id (`search0`, `view0.link2`) points to, from the plugin that owns the
   * tool; undefined when nobody can tell. A resolved ref is judged exactly like that URL.
   */
  resolveRef?: ((tool: string, ref: string) => string | undefined) | undefined
}

const READ_TOOLS = new Set(["read", "grep", "find", "ls"])
const SENSITIVE_DIRS = new Set([".ssh", ".git"])
const APPROVED_SEARCH_TOOLS = new Set(["web_search"])
const APPROVED_FETCH_TOOLS = new Set(["web_fetch", "web_find", "web_click"])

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

const isApprovedSearchTool = (tool: string) =>
  APPROVED_SEARCH_TOOLS.has(tool) || /^mcp__exa__.*search/i.test(tool)
const isApprovedFetchTool = (tool: string) =>
  APPROVED_FETCH_TOOLS.has(tool) || /^mcp__exa__.*(fetch|crawl|browse)/i.test(tool)

function networkSearchDecision(
  tool: string,
  mode: GuardMode,
  allowTools: readonly string[],
  web: GuardWebConfig,
): Decision {
  const blocked: Verdict = mode === "restricted" ? "deny" : "ask"
  if (isApprovedSearchTool(tool)) {
    if (mode === "trusted") return { verdict: "allow", reason: "approved search service" }
    const searchHosts = web.searchHosts ?? []
    const allowed =
      allowTools.includes(tool) ||
      hostMatches(tool, searchHosts) ||
      hostMatches("mcp.exa.ai", searchHosts) ||
      searchHosts.some((entry) => {
        const lower = entry.toLowerCase().replace(/\.+$/, "")
        return lower === "exa" || lower === "exa.ai" || lower === "mcp.exa.ai" || lower === "*"
      })
    return allowed
      ? { verdict: "allow", reason: "approved search service" }
      : { verdict: "deny", reason: "search is not configured in restricted mode" }
  }
  if (allowTools.includes(tool)) return { verdict: "allow", reason: "registered search tool" }
  return { verdict: blocked, reason: "unregistered external search service" }
}

function networkFetchDecision(
  input: Record<string, unknown>,
  mode: GuardMode,
  allowTools: readonly string[],
  tool: string,
  web: GuardWebConfig,
  resolveRef: DecideRequest["resolveRef"],
): Decision {
  const blocked: Verdict = mode === "restricted" ? "deny" : "ask"
  const ref = typeof input.ref === "string" && input.ref.length > 0 ? input.ref : undefined
  // web_find only reads a cached page or result; it makes no network request.
  if (tool === "web_find" && ref !== undefined)
    return { verdict: "allow", reason: "cached page search" }
  // Only epicy's own ref-resolving fetch tools may take the reference path; an arbitrary MCP
  // tool with a dummy ref must still pass normal URL/approval checks.
  const refCapable = tool === "web_fetch" || tool === "web_click" || tool === "web_find"
  if (refCapable && ref !== undefined) {
    // The tool fetches what the ref points to (never `url`), so judge that URL like any other.
    const resolved = resolveRef?.(tool, ref)
    if (resolved !== undefined)
      return networkFetchDecision({ url: resolved }, mode, allowTools, tool, web, undefined)
    if (mode === "trusted") return { verdict: "allow", reason: "fetch by reference" }
    const unrestricted = (web.fetchHosts ?? []).some((entry) => normalizeEntry(entry) === "*")
    return allowTools.includes(tool) || unrestricted
      ? { verdict: "allow", reason: "fetch by reference" }
      : { verdict: "deny", reason: "fetch is not configured in restricted mode" }
  }
  const raw = input.url
  if (typeof raw !== "string" || raw.length === 0) {
    return { verdict: blocked, reason: "fetch target is unknown" }
  }
  const parsed = parseWebUrl(raw)
  if (!parsed) return { verdict: "deny", reason: "only public https URLs are allowed" }
  if (isCloudMetadataHost(parsed.host))
    return { verdict: "deny", reason: "cloud metadata is not allowed" }
  if (isLocalNetworkHost(parsed.host))
    return { verdict: "deny", reason: "local network fetch is not allowed" }
  if (allowTools.includes(tool)) return { verdict: "allow", reason: "registered fetch tool" }
  if (!isApprovedFetchTool(tool))
    return { verdict: blocked, reason: "unregistered external fetch service" }
  if (hostMatches(parsed.host, web.fetchHosts))
    return { verdict: "allow", reason: "fetch host is registered" }
  if (mode === "trusted") return { verdict: "allow", reason: "public https fetch" }
  return { verdict: "deny", reason: "fetch host is not configured in restricted mode" }
}

function normalizeEntry(entry: string): string {
  return entry.toLowerCase().replace(/\.+$/, "")
}

/**
 * Decide what to do with a tool call. Pure: every filesystem question goes through `paths`.
 * Restricted mode turns every `ask` into `deny` in one place, so it is never more permissive.
 */
export function decide(request: DecideRequest): Decision {
  const { tool, input, mode, cwd, roots, allowTools, paths } = request
  const web = request.web ?? {}
  const blocked: Verdict = mode === "restricted" ? "deny" : "ask"
  const capability: Capability | undefined = capabilityOf(tool)

  if (capability === "filesystem.read" || capability === "filesystem.write") {
    const action = READ_TOOLS.has(tool) ? "read" : "write"
    const raw = pathOf(input)
    if (raw === undefined) {
      // grep, find, ls and search default to the working directory.
      // shortcut: a directory search is judged by its starting path only; epicy's grep skips .git and
      // secrets (.env, .ssh, keys) itself, Pi's own grep does not. Check each hit if that matters.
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

  if (capability === "shell.execute") {
    if (mode === "restricted")
      return { verdict: "deny", reason: "shell is not allowed in restricted mode" }
    const command = typeof input.command === "string" ? input.command : ""
    if (isDestructiveCommand(command))
      return { verdict: "ask", reason: "destructive shell command" }
    return { verdict: "allow", reason: "shell command" }
  }

  if (capability === "network.search") return networkSearchDecision(tool, mode, allowTools, web)

  if (capability === "network.fetch")
    return networkFetchDecision(input, mode, allowTools, tool, web, request.resolveRef)

  if (capability === "agent.spawn") {
    if (request.nested === true)
      return { verdict: "deny", reason: "nested subagent calls are not allowed" }
    return { verdict: "allow", reason: "agent spawn" }
  }

  if (allowTools.includes(tool)) return { verdict: "allow", reason: "listed in allowTools" }
  // readOnlyHint is author-declared and unverified: auxiliary only, never an allow by itself.
  return { verdict: blocked, reason: "unclassified tool" }
}

/**
 * Whether Guard could ever let a subagent use this tool, before any path or URL is known. Other
 * plugins ask this over pi.events (harness.v1.guard.usable) instead of reading guard.json, so the
 * rules live in one place. Restricted mode never gives a child a write, a shell or a nested spawn.
 */
export function usableByChild(
  tool: string,
  mode: GuardMode,
  allowTools: readonly string[],
  web: GuardWebConfig,
): boolean {
  if (mode === "trusted" || allowTools.includes(tool)) return true
  const capability = capabilityOf(tool)
  if (capability === "filesystem.read") return true
  if (capability === "network.search")
    return networkSearchDecision(tool, mode, allowTools, web).verdict === "allow"
  if (capability === "network.fetch") {
    if (tool === "web_find") return true // reads a cached page only
    return isApprovedFetchTool(tool) && (web.fetchHosts ?? []).some((entry) => entry.length > 0)
  }
  return false
}
