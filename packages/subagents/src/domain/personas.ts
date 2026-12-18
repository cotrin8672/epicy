/** Tools a persona may never hold, whatever the parent has: no shell, no writing, no recursion. */
export const FORBIDDEN_TOOLS: readonly string[] = [
  "bash",
  "powershell",
  "write",
  "edit",
  "spawn_subagent",
]

export type GuardPolicy =
  | { denyAll: true }
  | {
      denyAll?: false | undefined
      mode: "trusted" | "restricted"
      allowTools: readonly string[]
      searchHosts: readonly string[]
      fetchHosts: readonly string[]
    }

/** Whether Guard's policy would let a persona use this tool in the current mode. */
export function guardAllowsTool(tool: string, policy: GuardPolicy | undefined): boolean {
  if (policy === undefined) return true
  if (policy.denyAll) return false
  if (policy.mode === "trusted") return true
  if (policy.allowTools.includes(tool)) return true
  if (tool === "web_find") return true
  if (isWebSearchTool(tool)) {
    if (tool !== "web_search" && !/^mcp__exa__/i.test(tool)) return false
    const hosts = policy.searchHosts.map((entry) => entry.toLowerCase().replace(/\.+$/, ""))
    return hosts.some(
      (entry) =>
        entry === "*" ||
        entry === "exa" ||
        entry === "exa.ai" ||
        entry === "mcp.exa.ai" ||
        entry === tool.toLowerCase(),
    )
  }
  if (isWebFetchTool(tool)) {
    if (
      tool !== "web_fetch" &&
      tool !== "web_click" &&
      !/^mcp__exa__.*(fetch|crawl|browse)/i.test(tool)
    )
      return false
    return policy.fetchHosts.some((entry) => entry.length > 0)
  }
  return READ_ONLY.includes(tool)
}

export type PersonasConfig = {
  personas: readonly string[]
  webTools?: readonly string[] | undefined
}
export type ResolvedPersona =
  | { ok: true; tools: string[]; instructions: string; web: boolean }
  | { ok: false; reason: string }

const REPORT = "Answer with: status (completed or partial), summary, evidence, open questions."
const READ_ONLY = ["read", "grep", "find", "ls", "search"]
// Tools that reach local files or run code in other ways; never a web capability.
const NOT_WEB = ["apply_patch", "codemode", "tool_search"]
export const DEFAULT_WEB_TOOLS = ["web_search", "web_fetch", "web_find"]

const PERSONAS: Record<string, { tools: readonly string[] | "web"; instructions: string }> = {
  explorer: {
    tools: READ_ONLY,
    instructions: `You are an explorer subagent: read the code and report what you found; never change a file. Evidence is a file and a symbol. ${REPORT}`,
  },
  reviewer: {
    tools: READ_ONLY,
    instructions: `You are a reviewer subagent: judge the change and the files it touches on your own; never run project code or change a file. Evidence is a file, a line and a severity. ${REPORT}`,
  },
  web_searcher: {
    tools: "web", // only web tools with both search and fetch capability; never a local tool
    instructions: `You are a web_searcher subagent: research the question with your web tools and note where sources disagree. Evidence is a URL, a version and a date. ${REPORT}`,
  },
}

/** A tool that searches the web (never the local `search` tool). */
export function isWebSearchTool(name: string): boolean {
  return name === "web_search" || (name.startsWith("mcp__") && /search/i.test(name))
}

/** A tool that fetches or reads a web page (web_fetch covers cached pages and page links). */
export function isWebFetchTool(name: string): boolean {
  return (
    name === "web_fetch" ||
    name === "web_click" ||
    (name.startsWith("mcp__") && /(fetch|crawl|browse|get_page|read_url)/i.test(name))
  )
}

export function webCapabilities(tools: readonly string[]): { search: string[]; fetch: string[] } {
  return {
    search: tools.filter(isWebSearchTool),
    fetch: tools.filter(isWebFetchTool),
  }
}

/**
 * The tools a persona may use in this session, or why it cannot run. The parent's active tools are
 * the ceiling: a persona only narrows them and never gets a shell, a write or spawn_subagent.
 * web_searcher needs both a search capability and a page-fetch capability, not merely two tools.
 */
export function resolvePersona(
  name: string,
  config: PersonasConfig,
  parentTools: readonly string[],
): ResolvedPersona {
  const persona = Object.hasOwn(PERSONAS, name) ? PERSONAS[name] : undefined
  if (!persona) return { ok: false, reason: `unknown persona "${name}"` }
  if (!config.personas.includes(name))
    return { ok: false, reason: `"${name}" is not listed in the personas of epicy/subagents.json` }

  if (persona.tools === "web") {
    const wanted = config.webTools ?? DEFAULT_WEB_TOOLS
    if (wanted.length === 0)
      return {
        ok: false,
        reason: "set webTools in epicy/subagents.json to web search and fetch tools",
      }
    const local = wanted.filter(
      (tool) =>
        READ_ONLY.includes(tool) || NOT_WEB.includes(tool) || FORBIDDEN_TOOLS.includes(tool),
    )
    if (local.length > 0)
      return { ok: false, reason: `webTools must not include local tools (${local.join(", ")})` }
    const unknown = wanted.filter(
      (tool) => !isWebSearchTool(tool) && !isWebFetchTool(tool) && tool !== "web_find",
    )
    if (unknown.length > 0)
      return {
        ok: false,
        reason: `webTools must be web search or fetch tools (${unknown.join(", ")})`,
      }
    const available = [...new Set(wanted)].filter(
      (tool) => parentTools.includes(tool) && !FORBIDDEN_TOOLS.includes(tool),
    )
    const capabilities = webCapabilities(available)
    if (capabilities.search.length === 0)
      return { ok: false, reason: "web_searcher requires a web search tool" }
    if (capabilities.fetch.length === 0)
      return { ok: false, reason: "web_searcher requires a page fetch tool" }
    return { ok: true, tools: available, instructions: persona.instructions, web: true }
  }

  const tools = [...new Set(persona.tools)].filter(
    (tool) => parentTools.includes(tool) && !FORBIDDEN_TOOLS.includes(tool),
  )
  if (tools.length === 0)
    return { ok: false, reason: `no "${name}" tool is active in the parent session` }
  return { ok: true, tools, instructions: persona.instructions, web: false }
}
