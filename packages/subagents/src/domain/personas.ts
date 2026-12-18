/** Tools a persona may never hold, whatever the parent has: no shell, no writing, no recursion. */
export const FORBIDDEN_TOOLS: readonly string[] = [
  "bash",
  "powershell",
  "write",
  "edit",
  "spawn_subagent",
]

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
    tools: "web", // only plugins.subagents.webTools; never a local tool
    instructions: `You are a web_searcher subagent: research the question with your web tools and note where sources disagree. Evidence is a URL, a version and a date. ${REPORT}`,
  },
}

/**
 * The tools a persona may use in this session, or why it cannot run. The parent's active tools are
 * the ceiling: a persona only narrows them and never gets a shell, a write or spawn_subagent.
 */
export function resolvePersona(
  name: string,
  config: PersonasConfig,
  parentTools: readonly string[],
): ResolvedPersona {
  const persona = Object.hasOwn(PERSONAS, name) ? PERSONAS[name] : undefined
  if (!persona) return { ok: false, reason: `unknown persona "${name}"` }
  if (!config.personas.includes(name))
    return { ok: false, reason: `"${name}" is not listed in plugins.subagents.personas` }

  // Plan ch.11: web research needs both a search tool and page fetch; the user names them in webTools.
  const wanted = persona.tools === "web" ? (config.webTools ?? []) : persona.tools
  if (wanted.length === 0)
    return {
      ok: false,
      reason: "set plugins.subagents.webTools to a web search tool and web_fetch",
    }
  // A web persona never touches local files: local tools in webTools are a configuration error.
  const local =
    persona.tools === "web"
      ? wanted.filter((tool) => READ_ONLY.includes(tool) || NOT_WEB.includes(tool))
      : []
  if (local.length > 0)
    return { ok: false, reason: `webTools must not include local tools (${local.join(", ")})` }

  // A web_searcher needs every configured web tool; a half-capable one is not offered at all.
  const missing =
    persona.tools === "web" ? wanted.filter((tool) => !parentTools.includes(tool)) : []
  if (missing.length > 0)
    return { ok: false, reason: `the parent session has no ${missing.join(", ")}` }
  const tools = [...new Set(wanted)].filter(
    (tool) => parentTools.includes(tool) && !FORBIDDEN_TOOLS.includes(tool),
  )
  if (tools.length === 0)
    return { ok: false, reason: `no "${name}" tool is active in the parent session` }
  return { ok: true, tools, instructions: persona.instructions, web: persona.tools === "web" }
}
