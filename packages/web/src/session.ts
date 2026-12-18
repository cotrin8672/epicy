import type { ExtensionAPI, ExtensionToolContext } from "@earendil-works/pi-coding-agent"
import { ask, type Events, scopeFrom } from "@internal/contracts"
import { type Static, Type } from "typebox"
import { envExaApiKey, readExaApiKey, storedExaKey } from "./adapters/auth.ts"
import { createExaHttpProvider, createExaToolProvider } from "./adapters/exa.ts"
import { createPinnedFetch, type FetchLike, lookupAll, type LookupLike } from "./adapters/http.ts"
import { type AuthSource, authSource } from "./domain/auth.ts"
import { BoundedTtlCache, newRefTag, RefStore } from "./domain/cache.ts"
import type { FetchedPage, PageLink } from "./domain/content.ts"
import type { SearchProvider, SearchResult } from "./domain/search.ts"

export const schema = Type.Object(
  {
    enabled: Type.Boolean(),
    provider: Type.Literal("exa"),
    maxResults: Type.Integer({ minimum: 1 }),
  },
  { additionalProperties: false },
)
export type Config = Static<typeof schema>
export const defaults: Config = { enabled: true, provider: "exa", maxResults: 5 }

/** Plan 4.8 limits: fetch budget and returned/read budgets are separate. */
export const TIMEOUT_MS = 10_000
export const MAX_FETCH_BYTES = 2 * 1024 * 1024
export const DEFAULT_FETCH_CHARS = 8000
export const MAX_PAGE_LINKS = 20
/** Queries of one web_search call run at most this many at a time (Exa's anonymous tier is strict). */
export const SEARCH_CONCURRENCY = 2
/** After a rate limit, searches fail fast for this long instead of hitting the limit again. */
export const RATE_LIMIT_COOLDOWN_MS = 60_000
export const MCP_SERVER_NAME = "exa"
export const MCP_SEARCH_TOOL = "mcp__exa__web_search_exa"
export const TOOL_NAMES = ["web_search", "web_fetch", "web_find"] as const

export type PageEntry = { page: FetchedPage; ref: string; links: PageLink[] }

/** Caches and reference ids of one session run; /web clear replaces all of it (and the ref tag). */
export type WebStore = {
  searchCache: BoundedTtlCache<SearchResult[]>
  pageCache: BoundedTtlCache<PageEntry>
  pageAliases: Map<string, string>
  refs: RefStore
  /** Searches in flight, so the same query asked twice at once is sent once. */
  inflight: Map<string, Promise<SearchResult[]>>
}

export type WebDeps = {
  fetch?: FetchLike | undefined
  lookup?: LookupLike | undefined
  /** Clock for the rate-limit cooldown (tests). */
  now?: (() => number) | undefined
  /** Reference id tag of each new store (tests). */
  refTag?: (() => string) | undefined
}

export class WebSession {
  readonly fetch: FetchLike
  readonly lookup: LookupLike
  readonly now: () => number
  private readonly refTag: () => string
  config: Config | undefined
  enabled = false
  store: WebStore
  cooldownUntil = 0
  mcpRegistered = false
  readonly registered = new Set<string>()
  readonly existingTools = new Set<string>()

  constructor(
    readonly pi: ExtensionAPI,
    deps: WebDeps,
  ) {
    this.fetch = deps.fetch ?? createPinnedFetch()
    this.lookup = deps.lookup ?? lookupAll
    this.now = deps.now ?? Date.now
    this.refTag = deps.refTag ?? newRefTag
    this.store = this.newStore()
  }

  newStore(): WebStore {
    return {
      searchCache: new BoundedTtlCache({
        maxEntries: 100,
        maxBytes: 2_000_000,
        ttlMs: 10 * 60_000,
        sizeOf: (results) => JSON.stringify(results).length,
      }),
      pageCache: new BoundedTtlCache({
        maxEntries: 32,
        maxBytes: 8 * 1024 * 1024,
        ttlMs: Number.POSITIVE_INFINITY,
        sizeOf: (entry) => Buffer.byteLength(entry.page.body) + entry.links.length * 120,
      }),
      pageAliases: new Map(),
      refs: new RefStore({ tag: this.refTag() }),
      inflight: new Map(),
    }
  }

  active(): boolean {
    return this.enabled && this.config !== undefined
  }

  /** The credential the next search uses, judged the same way the search provider picks it. */
  authSource(): AuthSource {
    return authSource({
      envKey: envExaApiKey() !== undefined,
      stored: storedExaKey().state,
      mcpTool: this.pi.getAllTools().some((tool) => tool.name === MCP_SEARCH_TOOL),
    })
  }

  /** An API key wins; else Pi's MCP tool (OAuth); else anonymous HTTP to the same endpoint. */
  providerFor(ctx: ExtensionToolContext, signal: AbortSignal | undefined): SearchProvider {
    const apiKey = readExaApiKey()
    if (!apiKey && ctx.tools.some((tool) => tool.name === MCP_SEARCH_TOOL)) {
      return createExaToolProvider(
        (name, args) => ctx.executeTool(name, args, signal ? { signal } : undefined),
        MCP_SEARCH_TOOL,
      )
    }
    return createExaHttpProvider({ fetch: this.fetch, lookup: this.lookup, apiKey })
  }

  /** The URL a reference id points to, and whether its page is already cached. */
  resolveRef(ref: string): { url: string; cached: boolean } | undefined {
    const found = this.store.refs.get(ref)
    if (!found) return undefined
    if (found.kind === "view") return { url: found.url, cached: true }
    if (found.kind === "link") return { url: found.url, cached: false }
    return { url: found.result.url, cached: false }
  }

  /**
   * Make a cached page's reference ids valid again: the ref store keeps the newest 1000 ids, so a
   * page that stayed cached longer could otherwise show ids that no longer resolve.
   */
  ensureRefs(entry: PageEntry): PageEntry {
    if (this.store.refs.get(entry.ref)) return entry
    const ref = this.store.refs.addView(entry.page.finalUrl)
    const links = entry.links.map((link) => ({
      ...link,
      ref: this.store.refs.addLink(ref, link.url),
    }))
    const fresh = { ...entry, ref, links }
    this.store.pageCache.set(canonicalUrl(entry.page.finalUrl), fresh)
    return fresh
  }

  /** Why Guard (when installed) refuses this redirect target, or undefined to go ahead. */
  redirectRefusal(ctx: ExtensionToolContext, url: string): string | undefined {
    const reply = ask(this.pi.events, "harness.v1.guard.check", {
      ...scopeFrom(ctx),
      tool: "web_fetch",
      input: { url },
    })
    if (!reply || reply.answer.verdict === "allow") return undefined
    // No dialog in the middle of a fetch: an "ask" for a redirect target is a refusal.
    return `pi-guard: ${reply.answer.reason}`
  }

  emit(
    ctx: ExtensionToolContext,
    event: Omit<Events["harness.v1.web"], keyof ReturnType<typeof scopeFrom>>,
  ): void {
    this.pi.events.emit("harness.v1.web", {
      ...scopeFrom(ctx),
      ...event,
    } satisfies Events["harness.v1.web"])
  }
}

export function canonicalUrl(raw: string): string {
  try {
    return new URL(raw).href
  } catch {
    return raw
  }
}
