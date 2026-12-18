import { isIP } from "node:net"
import {
  extractMcpText,
  parseExaResults,
  type SearchProvider,
  type SearchRequest,
  type SearchResponse,
} from "../domain/search.ts"
import { isBlockedAddress, isBlockedHostname } from "../domain/url.ts"
import { type FetchLike, lookupAll } from "./http.ts"

export const EXA_ENDPOINT = "https://mcp.exa.ai/mcp"
export const EXA_SEARCH_TOOL = "web_search_exa"

export class RateLimitError extends Error {
  constructor(message = "rate limited") {
    super(message)
    this.name = "RateLimitError"
  }
}

type ExaOptions = {
  fetch: FetchLike
  lookup?: (hostname: string) => Promise<string[]>
  apiKey?: string | undefined
  endpoint?: string | undefined
  timeoutMs?: number | undefined
  now?: (() => Date) | undefined
}

async function pinnedAddress(host: string, lookupFn: (hostname: string) => Promise<string[]>) {
  if (isBlockedHostname(host)) throw new Error(`host ${host} is not allowed`)
  if (isIP(host) !== 0) {
    if (isBlockedAddress(host)) throw new Error(`address ${host} is not allowed`)
    return host
  }
  const addresses = await lookupFn(host)
  if (addresses.length === 0) throw new Error(`no addresses found for ${host}`)
  const blocked = addresses.find(isBlockedAddress)
  if (blocked !== undefined) throw new Error(`address ${blocked} for ${host} is not allowed`)
  return addresses[0]!
}

/** Exa's hosted MCP endpoint over direct HTTP, with the same public-address checks as page fetch. */
export function createExaHttpProvider(options: ExaOptions): SearchProvider {
  const endpoint = options.endpoint ?? EXA_ENDPOINT
  const timeoutMs = options.timeoutMs ?? 10_000
  const lookupFn = options.lookup ?? lookupAll
  let id = 0
  return {
    id: "exa",
    async search(request: SearchRequest, signal: AbortSignal): Promise<SearchResponse> {
      const url = new URL(endpoint)
      const address = await pinnedAddress(url.hostname, lookupFn)
      const timeout = AbortSignal.timeout(timeoutMs)
      const combined = AbortSignal.any([signal, timeout])
      const args: Record<string, unknown> = {
        query: request.query,
        numResults: request.limit,
      }
      if (request.domains && request.domains.length > 0) args.includeDomains = [...request.domains]
      if (request.recency !== undefined) {
        const days = Math.max(1, request.recency)
        const now = options.now?.() ?? new Date()
        args.startPublishedDate = new Date(now.getTime() - days * 86_400_000).toISOString()
      }
      const response = await options.fetch(url.href, {
        method: "POST",
        signal: combined,
        address,
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(options.apiKey ? { "x-api-key": options.apiKey } : {}),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: ++id,
          method: "tools/call",
          params: { name: EXA_SEARCH_TOOL, arguments: args },
        }),
      })
      if (response.status === 429) throw new RateLimitError("exa rate limit reached")
      if (!response.ok) throw new Error(`search failed with status ${response.status}`)
      const text = extractMcpText(await response.text(), response.headers.get("content-type"))
      return { results: parseExaResults(text).slice(0, request.limit) }
    },
  }
}

/** Runs Exa through the parent session's MCP tool (when pi registered it), reusing its auth. */
export function createExaToolProvider(
  executeTool: (name: string, args: unknown) => Promise<{ isError: boolean; result: unknown }>,
  toolName: string,
): SearchProvider {
  return {
    id: `exa-mcp:${toolName}`,
    async search(request: SearchRequest, _signal: AbortSignal): Promise<SearchResponse> {
      const args: Record<string, unknown> = { query: request.query, numResults: request.limit }
      if (request.domains && request.domains.length > 0) args.includeDomains = [...request.domains]
      if (request.recency !== undefined) {
        const days = Math.max(1, request.recency)
        args.startPublishedDate = new Date(Date.now() - days * 86_400_000).toISOString()
      }
      const outcome = await executeTool(toolName, args)
      const content = (
        outcome.result as { content?: { type?: string; text?: string }[] } | undefined
      )?.content
      const text = (content ?? [])
        .filter((block) => block.type === "text" && typeof block.text === "string")
        .map((block) => block.text)
        .join("\n")
      if (outcome.isError) {
        if (/rate.?limit|429/i.test(text)) throw new RateLimitError(text)
        throw new Error(text || "search tool returned an error")
      }
      return { results: parseExaResults(text).slice(0, request.limit) }
    },
  }
}
