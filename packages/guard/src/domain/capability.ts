/** What a tool can do, independent of its implementation and its author-declared hint. */
export type Capability =
  | "filesystem.read"
  | "filesystem.write"
  | "shell.execute"
  | "network.search"
  | "network.fetch"
  | "agent.spawn"

const CAPABILITIES: Record<string, Capability> = {
  read: "filesystem.read",
  grep: "filesystem.read",
  find: "filesystem.read",
  ls: "filesystem.read",
  search: "filesystem.read",
  write: "filesystem.write",
  edit: "filesystem.write",
  apply_patch: "filesystem.write",
  bash: "shell.execute",
  powershell: "shell.execute",
  web_search: "network.search",
  web_fetch: "network.fetch",
  web_find: "network.fetch",
  web_click: "network.fetch",
  spawn_subagent: "agent.spawn",
}

/** The capability of a known tool; unknown tools unclassified (never guessed from readOnlyHint). */
export function capabilityOf(tool: string): Capability | undefined {
  if (Object.hasOwn(CAPABILITIES, tool)) return CAPABILITIES[tool]
  if (tool.startsWith("mcp__")) {
    if (/search/i.test(tool)) return "network.search"
    if (/(fetch|crawl|browse|get_page|read_url)/i.test(tool)) return "network.fetch"
  }
  return undefined
}
