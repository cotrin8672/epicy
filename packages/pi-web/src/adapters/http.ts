import { lookup } from "node:dns/promises"
import { isIP } from "node:net"
import { classifyContentType, type FetchedPage, htmlToMarkdown } from "../domain/content.ts"
import { isBlockedAddress, parseAllowedUrl } from "../domain/url.ts"

export type FetchLike = (
  url: string,
  init: { redirect: "manual"; signal: AbortSignal },
) => Promise<Response>
export type LookupLike = (hostname: string) => Promise<string[]>

export type FetchDeps = {
  fetch: FetchLike
  lookup: LookupLike
  timeoutMs: number
  maxBytes: number
  signal?: AbortSignal | undefined
  now?: () => Date
}

export const lookupAll: LookupLike = async (hostname) =>
  (await lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address)

const MAX_REDIRECTS = 5
const REDIRECTS = new Set([301, 302, 303, 307, 308])

/** Fetch one page over HTTPS. Every redirect hop is validated again before it is requested. */
export async function fetchPage(rawUrl: string, deps: FetchDeps): Promise<FetchedPage> {
  const timeout = AbortSignal.timeout(deps.timeoutMs)
  const signal = deps.signal ? AbortSignal.any([timeout, deps.signal]) : timeout
  const requested = parseAllowedUrl(rawUrl)
  let url = requested

  for (let hop = 0; ; hop++) {
    await assertPublicHost(url, deps.lookup)
    const response = await deps.fetch(url.href, { redirect: "manual", signal })
    const location = response.headers.get("location")
    if (REDIRECTS.has(response.status) && location !== null) {
      await response.body?.cancel()
      if (hop >= MAX_REDIRECTS) throw new Error(`too many redirects (max ${MAX_REDIRECTS})`)
      url = parseAllowedUrl(new URL(location, url).href)
      continue
    }
    if (!response.ok) throw new Error(`request failed with status ${response.status}`)

    const contentType = response.headers.get("content-type") ?? ""
    const kind = classifyContentType(contentType)
    if (kind === "unsupported")
      throw new Error(`unsupported content type: ${contentType || "none"}`)
    const { text, truncated } = await readBody(response, deps.maxBytes)
    return {
      requestedUrl: requested.href,
      finalUrl: url.href,
      fetchedAt: (deps.now?.() ?? new Date()).toISOString(),
      contentType,
      truncated,
      body: kind === "html" ? htmlToMarkdown(text) : text,
    }
  }
}

// shortcut: DNS is checked before the request, so a host that re-resolves (DNS rebinding) between
// the check and the connection is not caught; pin the address in a custom agent if that matters.
async function assertPublicHost(url: URL, lookup: LookupLike): Promise<void> {
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1")
  const addresses = isIP(host) ? [host] : await lookup(host)
  if (addresses.length === 0) throw new Error(`no addresses found for ${host}`)
  const blocked = addresses.find(isBlockedAddress)
  if (blocked !== undefined) throw new Error(`address ${blocked} for ${host} is not allowed`)
}

async function readBody(
  response: Response,
  maxBytes: number,
): Promise<{ text: string; truncated: boolean }> {
  if (!response.body) return { text: "", truncated: false }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ""
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return { text: text + decoder.decode(), truncated: false }
    const room = maxBytes - size
    if (value.byteLength > room) {
      await reader.cancel()
      // Without `stream: true` a character split by the cap would become U+FFFD; drop it instead.
      return {
        text: text + decoder.decode(value.subarray(0, room), { stream: true }),
        truncated: true,
      }
    }
    text += decoder.decode(value, { stream: true })
    size += value.byteLength
  }
}
