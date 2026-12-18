import { mkdir, writeFile } from "node:fs/promises"
import { dirname } from "node:path"
import { readUserConfig, userConfigPath } from "@internal/config"
import { deleteExaApiKey, saveExaApiKey } from "./adapters/auth.ts"
import { EXA_ENDPOINT } from "./adapters/exa.ts"
import { authLabel, logoutReport } from "./domain/auth.ts"
import { webCompletions } from "./domain/commands.ts"
import {
  type Config,
  defaults,
  MCP_SEARCH_TOOL,
  MCP_SERVER_NAME,
  type WebSession,
} from "./session.ts"

type Notify = { ui: { notify: (m: string, t?: "info" | "warning" | "error") => void } }

export function registerWebCommand(session: WebSession, registerTools: () => void): void {
  const pi = session.pi
  pi.registerCommand("web", {
    description: "Web settings: /web [status|enable|disable|login|logout|provider|clear]",
    getArgumentCompletions: webCompletions,
    handler: async (args, ctx) => {
      const sub = args.trim().split(/\s+/)[0]?.toLowerCase() ?? ""
      if (sub === "enable" || sub === "disable") {
        const on = sub === "enable"
        const next = await persistEnabled(ctx, on, session.config)
        if (next === undefined) return
        session.config = next
        session.enabled = on
        if (on) {
          session.existingTools.clear()
          for (const tool of pi.getAllTools()) session.existingTools.add(tool.name)
          registerTools()
          pi.setActiveTools([...new Set([...pi.getActiveTools(), ...session.registered])])
        } else {
          if (session.registered.size > 0)
            pi.setActiveTools(pi.getActiveTools().filter((name) => !session.registered.has(name)))
          unregisterMcp(session)
        }
        ctx.ui.notify(`web ${on ? "enabled" : "disabled"}`, "info")
        return
      }
      if (sub === "login") {
        const choice = await ctx.ui.select("Exa authentication", ["API key", "OAuth (via /mcp)"])
        if (choice === "API key") {
          const key = await ctx.ui.input("Exa API key (empty for anonymous)")
          if (key === undefined) {
            ctx.ui.notify("Login cancelled; credentials unchanged", "info")
            return
          }
          try {
            if (key.trim()) await saveExaApiKey(key.trim())
            else await deleteExaApiKey()
          } catch (error) {
            ctx.ui.notify(`Could not update Exa credentials: ${String(error)}`, "warning")
            return
          }
          const source = session.authSource()
          ctx.ui.notify(
            `Exa authentication: ${authLabel(source)}`,
            source === (key.trim() ? "api-key" : "anonymous") ? "info" : "warning",
          )
        } else if (choice === "OAuth (via /mcp)") {
          try {
            if (!session.mcpRegistered) {
              pi.registerMcpServer(MCP_SERVER_NAME, { url: EXA_ENDPOINT, exposure: "codemode" })
              session.mcpRegistered = true
            }
            ctx.ui.notify("Exa registered as an MCP server. Run /mcp to sign in.", "info")
          } catch (error) {
            ctx.ui.notify(`Could not register Exa MCP server: ${String(error)}`, "warning")
          }
        }
        return
      }
      if (sub === "logout") {
        let removeError: string | undefined
        try {
          await deleteExaApiKey()
        } catch (error) {
          removeError = error instanceof Error ? error.message : String(error)
        }
        const unregisteredMcp = unregisterMcp(session)
        const report = logoutReport({ removeError, after: session.authSource(), unregisteredMcp })
        ctx.ui.notify(report.message, report.level)
        return
      }
      if (sub === "provider") {
        ctx.ui.notify(
          "Provider: Exa (anonymous, API key or Pi MCP OAuth). Others are not implemented yet.",
          "info",
        )
        return
      }
      if (sub === "clear") {
        session.store = session.newStore()
        ctx.ui.notify("web cache cleared; earlier reference ids no longer resolve", "info")
        return
      }
      ctx.ui.notify(statusText(session), "info")
    },
  })
}

/** Removes the Exa MCP server this plugin registered; true when there was one. */
export function unregisterMcp(session: WebSession): boolean {
  if (!session.mcpRegistered) return false
  session.pi.unregisterMcpServer(MCP_SERVER_NAME)
  session.mcpRegistered = false
  return true
}

function statusText(session: WebSession): string {
  const tools = new Set(session.pi.getAllTools().map((tool) => tool.name))
  const active = session.active()
  const search = active && (tools.has("web_search") || tools.has(MCP_SEARCH_TOOL))
  const wait = session.cooldownUntil - session.now()
  return [
    "Provider: Exa",
    `Authentication: ${authLabel(session.authSource())}`,
    `Connection: ${active ? "Configured" : "Disabled"}`,
    `Search: ${search ? "Available" : "Unavailable"}`,
    `Fetch: ${active && tools.has("web_fetch") ? "Available" : "Unavailable"}`,
    `Cache: ${session.store.searchCache.size + session.store.pageCache.size} entries`,
    `Rate limit: ${wait > 0 ? `cooling down, ${Math.ceil(wait / 1000)} s left` : "OK"}`,
  ].join("\n")
}

async function persistEnabled(
  ctx: Notify,
  enabled: boolean,
  current: Config | undefined,
): Promise<Config | undefined> {
  const path = userConfigPath("web")
  let settings: Record<string, unknown> = {}
  try {
    settings = readUserConfig("web") ?? {}
  } catch {
    // Never overwrite an unreadable or invalid file: it holds the user's own settings.
    ctx.ui.notify("epicy/web.json is not valid JSON; refusing to overwrite it", "warning")
    return undefined
  }
  try {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, `${JSON.stringify({ ...settings, enabled }, null, 2)}\n`, "utf8")
  } catch (error) {
    ctx.ui.notify(`could not save web config: ${String(error)}`, "warning")
    return undefined
  }
  return { ...(current ?? defaults), enabled }
}
