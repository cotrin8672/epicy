import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { loadConfig } from "@internal/config"
import type { Events } from "@internal/contracts"
import { registerWebCommand, unregisterMcp } from "./commands.ts"
import { defaults, schema, TOOL_NAMES, type WebDeps, WebSession } from "./session.ts"
import { registerFetch } from "./tools/fetch.ts"
import { registerFind } from "./tools/find.ts"
import { registerSearch } from "./tools/search.ts"

export type { WebDeps } from "./session.ts"

export function createWeb(deps: WebDeps = {}) {
  return function web(pi: ExtensionAPI) {
    const session = new WebSession(pi, deps)
    let unsubscribe: (() => void) | undefined

    function registerTools(): void {
      for (const name of TOOL_NAMES) {
        if (session.registered.has(name) || session.existingTools.has(name)) continue
        session.registered.add(name)
        if (name === "web_search") registerSearch(session)
        else if (name === "web_fetch") registerFetch(session)
        else registerFind(session)
      }
    }

    pi.on("session_start", (_event, ctx) => {
      // User-level only: a project file cannot open outbound requests (plan ch.02).
      const { config, diagnostics } = loadConfig(ctx, "web", schema, defaults, { userOnly: true })
      for (const message of diagnostics) ctx.ui.notify(message, "warning")
      session.config = config
      session.enabled = config?.enabled === true
      session.store = session.newStore()
      session.existingTools.clear()
      for (const tool of pi.getAllTools()) session.existingTools.add(tool.name)

      // Tell Guard which URL a reference id stands for, so it judges the URL actually fetched.
      unsubscribe?.()
      const id = ctx.sessionManager.getSessionId()
      unsubscribe = pi.events.on("harness.v1.web.resolve", (data) => {
        const query = data as Events["harness.v1.web.resolve"]
        if (query.session !== id || !session.registered.has(query.tool)) return
        query.reply(session.resolveRef(query.ref)?.url)
      })
      if (session.active()) registerTools()
    })
    pi.on("session_shutdown", () => {
      unsubscribe?.()
      unsubscribe = undefined
      unregisterMcp(session)
    })

    registerWebCommand(session, registerTools)
  }
}

export default createWeb()
