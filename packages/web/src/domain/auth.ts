/** Where the Exa credential of the next search comes from, in the order searches use them. */
export type AuthSource = "environment" | "api-key" | "oauth" | "anonymous" | "unknown"

export type AuthFacts = {
  /** EXA_API_KEY is set (non-empty). */
  envKey: boolean
  /** Pi's auth.json: holds an exa key, holds none, or cannot be read (then we cannot tell). */
  stored: "present" | "absent" | "unreadable"
  /** An Exa MCP search tool is available (signed in through Pi's /mcp). */
  mcpTool: boolean
}

/** The credential the next search really uses: env key, stored key, MCP (OAuth), else none. */
export function authSource(facts: AuthFacts): AuthSource {
  if (facts.envKey) return "environment"
  if (facts.stored === "present") return "api-key"
  if (facts.stored === "unreadable") return "unknown"
  if (facts.mcpTool) return "oauth"
  return "anonymous"
}

export function authLabel(source: AuthSource): string {
  switch (source) {
    case "environment":
      return "API key from the EXA_API_KEY environment variable"
    case "api-key":
      return "API key stored in Pi's auth.json"
    case "oauth":
      return "OAuth through Pi's MCP connection (/mcp)"
    case "anonymous":
      return "anonymous (free, rate limited)"
    case "unknown":
      return "unknown (auth.json cannot be read)"
  }
}

/**
 * What /web logout must tell the user, from what is still in effect afterwards. Logout only removes
 * what this plugin stored; an environment variable or Pi's own MCP sign-in keep working, and the
 * message says so instead of claiming the session is anonymous.
 */
export function logoutReport(input: {
  removeError?: string | undefined
  after: AuthSource
  /** This plugin had registered the Exa MCP server (OAuth tokens stay in Pi's MCP store). */
  unregisteredMcp: boolean
}): { level: "info" | "warning"; message: string } {
  const notes: string[] = []
  if (input.unregisteredMcp)
    notes.push("An OAuth sign-in stays in Pi's MCP credentials; remove it with /mcp.")
  const tail = notes.length > 0 ? ` ${notes.join(" ")}` : ""
  if (input.removeError !== undefined)
    return {
      level: "warning",
      message: `Could not remove the stored Exa API key (${input.removeError}); searches still use it.${tail}`,
    }
  switch (input.after) {
    case "environment":
      return {
        level: "warning",
        message: `Stored credentials removed, but EXA_API_KEY is set in the environment and is still used. Unset it to search anonymously.${tail}`,
      }
    case "oauth":
      return {
        level: "warning",
        message: `Stored credentials removed, but an Exa MCP server from your mcp.json is still signed in and used; sign out with /mcp.${tail}`,
      }
    case "unknown":
      return {
        level: "warning",
        message: `Stored credentials removed as far as possible, but auth.json cannot be read, so the credential in use is unknown.${tail}`,
      }
    case "api-key":
      return {
        level: "warning",
        message: `An Exa API key is still stored in auth.json and used.${tail}`,
      }
    case "anonymous":
      return {
        level: "info",
        message: `Exa credentials removed; searches are anonymous now (free, rate limited).${tail}`,
      }
  }
}
