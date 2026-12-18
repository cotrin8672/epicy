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
export type PersonaOrigin = "built-in" | "user" | "project"

/** One persona: the three built-ins, or a Markdown file the user wrote. */
export type PersonaDef = {
  name: string
  /** Local read-only tools, or "web" for the web tools of `webTools`. */
  tools: readonly string[] | "web"
  instructions: string
  description: string
  /** Default `provider/id` and thinking level of this persona's child. */
  model?: string | undefined
  thinking?: string | undefined
  origin: PersonaOrigin
}

export type ResolvedPersona =
  | {
      ok: true
      tools: string[]
      instructions: string
      web: boolean
      model?: string | undefined
      thinking?: string | undefined
      origin: PersonaOrigin
    }
  | { ok: false; reason: string }

const REPORT = "Answer with: status (completed or partial), summary, evidence, open questions."
export const READ_ONLY = ["read", "grep", "find", "ls"]
// Tools that reach local files or run code in other ways; never a web capability.
const NOT_WEB = ["apply_patch", "codemode", "tool_search"]
export const DEFAULT_WEB_TOOLS = ["web_search", "web_fetch", "web_find"]

export const BUILT_IN_PERSONAS: Record<string, PersonaDef> = {
  explorer: {
    name: "explorer",
    tools: READ_ONLY,
    description: "explore local code and report files and symbols",
    instructions: `You are an explorer subagent: read the code and report what you found; never change a file. Evidence is a file and a symbol. ${REPORT}`,
    origin: "built-in",
  },
  reviewer: {
    name: "reviewer",
    tools: READ_ONLY,
    description: "review a change independently: file, line, severity",
    instructions: `You are a reviewer subagent: judge the change and the files it touches on your own; never run project code or change a file. Evidence is a file, a line and a severity. ${REPORT}`,
    origin: "built-in",
  },
  web_searcher: {
    name: "web_searcher",
    tools: "web", // only web tools with both search and fetch capability; never a local tool
    description: "research external sources: URL, version, date",
    instructions: `You are a web_searcher subagent: research the question with your web tools and note where sources disagree. Evidence is a URL, a version and a date. ${REPORT}`,
    origin: "built-in",
  },
}

const NAME = /^[a-z][a-z0-9_-]{0,39}$/i
const KEYS = new Set(["tools", "description", "model", "thinking"])

function parseList(value: string): string[] {
  return value
    .replace(/^\[|\]$/g, "")
    .split(",")
    .map((item) => item.trim().replace(/^["']|["']$/g, ""))
    .filter((item) => item !== "")
}

/**
 * Parse `<name>.md`: a small frontmatter (`tools`, `description`, `model`, `thinking`) and the
 * body as the persona's instructions. Tools are limited to the read-only set, or `web`, so a file
 * can narrow a persona but never widen what a child may do.
 */
export function parsePersonaFile(
  name: string,
  raw: string,
  origin: PersonaOrigin,
): PersonaDef | { error: string } {
  if (!NAME.test(name)) return { error: `"${name}" is not a valid persona name` }
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n([\s\S]*))?$/.exec(raw)
  if (!match) return { error: "needs a frontmatter block (--- ... ---) with tools" }
  const fields = new Map<string, string>()
  for (const line of (match[1] ?? "").split(/\r?\n/)) {
    if (line.trim() === "" || line.trim().startsWith("#")) continue
    const colon = line.indexOf(":")
    if (colon <= 0) return { error: `cannot read frontmatter line "${line.trim()}"` }
    const key = line.slice(0, colon).trim()
    if (!KEYS.has(key)) return { error: `unknown frontmatter key "${key}"` }
    fields.set(
      key,
      line
        .slice(colon + 1)
        .trim()
        .replace(/^["']|["']$/g, ""),
    )
  }
  const toolsRaw = fields.get("tools")
  if (toolsRaw === undefined) return { error: "tools is required (read-only tools, or web)" }
  const listed = parseList(toolsRaw)
  let tools: readonly string[] | "web"
  if (listed.length === 1 && listed[0] === "web") tools = "web"
  else {
    const bad = listed.filter((tool) => !READ_ONLY.includes(tool))
    if (listed.length === 0 || bad.length > 0)
      return {
        error: `tools must be some of ${READ_ONLY.join(", ")}, or web (got ${bad.join(", ") || "nothing"})`,
      }
    tools = [...new Set(listed)]
  }
  const instructions = (match[2] ?? "").trim()
  if (instructions === "") return { error: "the body (the persona's instructions) is empty" }
  const model = fields.get("model")
  const thinking = fields.get("thinking")
  return {
    name,
    tools,
    instructions: `${instructions}\n\n${REPORT}`,
    description: fields.get("description") || `custom persona (${origin})`,
    ...(model ? { model } : {}),
    ...(thinking ? { thinking } : {}),
    origin,
  }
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
  custom: Readonly<Record<string, PersonaDef>> = {},
): ResolvedPersona {
  // A persona file with the same name replaces the built-in; a file is enabled by existing.
  const persona = Object.hasOwn(custom, name)
    ? custom[name]
    : Object.hasOwn(BUILT_IN_PERSONAS, name)
      ? BUILT_IN_PERSONAS[name]
      : undefined
  if (!persona) return { ok: false, reason: `unknown persona "${name}"` }
  if (persona.origin === "built-in" && !config.personas.includes(name))
    return { ok: false, reason: `"${name}" is not listed in the personas of epicy/subagents.json` }
  const meta = { model: persona.model, thinking: persona.thinking, origin: persona.origin }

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
    return { ok: true, tools: available, instructions: persona.instructions, web: true, ...meta }
  }

  const tools = [...new Set(persona.tools)].filter(
    (tool) => parentTools.includes(tool) && !FORBIDDEN_TOOLS.includes(tool),
  )
  if (tools.length === 0)
    return { ok: false, reason: `no "${name}" tool is active in the parent session` }
  return { ok: true, tools, instructions: persona.instructions, web: false, ...meta }
}
