import { lookup } from "node:dns/promises"
import { request } from "node:https"
import { isIP, type LookupFunction } from "node:net"
import { Readable } from "node:stream"
import {
  classifyContentType,
  extractArticle,
  type FetchedPage,
  htmlToMarkdown,
  type PageLink,
} from "../domain/content.ts"
import { isBlockedAddress, isBlockedHostname, parseAllowedUrl } from "../domain/url.ts"

export type FetchInit = {
  redirect?: "manual" | undefined
  signal: AbortSignal
  address?: string | undefined
  method?: string | undefined
  headers?: Record<string, string> | undefined
  body?: string | undefined
}
export type FetchLike = (url: string, init: FetchInit) => Promise<Response>
export type LookupLike = (hostname: string) => Promise<string[]>

export type FetchDeps = {
  fetch: FetchLike
  lookup: LookupLike
  timeoutMs: number
  maxBytes: number
  signal?: AbortSignal | undefined
  now?: () => Date
  /**
   * Whether a redirect target may be requested; returns why not. The first URL was already judged
   * (by Guard's tool_call, possibly with the user's approval), so only redirect hops are asked.
   */
  allowRedirect?: ((url: string) => string | undefined) | undefined
}

export const lookupAll: LookupLike = async (hostname) =>
  (await lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address)

const MAX_REDIRECTS = 5
const REDIRECTS = new Set([301, 302, 303, 307, 308])

export type PinnedRequestFn = (
  url: URL,
  options: {
    method: string
    signal: AbortSignal
    headers: Record<string, string>
    lookup?: LookupFunction | undefined
  },
  callback: (res: {
    statusCode?: number | undefined
    headers: Record<string, string | string[] | undefined>
    stream: Readable
  }) => void,
) => {
  on(event: "error", listener: (error: Error) => void): unknown
  write(chunk: string): unknown
  end(): unknown
}

/**
 * Default fetch: connect only to the address that was already checked, so a second DNS answer
 * between the check and the request (DNS rebinding) cannot redirect the connection inward.
 * Cookies and site credentials are never sent.
 */
export function createPinnedFetch(
  requestFn: PinnedRequestFn = ((
    url: URL,
    options: Parameters<PinnedRequestFn>[1],
    callback: Parameters<PinnedRequestFn>[2],
  ) =>
    request(url, options, (res) =>
      callback({
        statusCode: res.statusCode,
        headers: res.headers,
        stream: res,
      }),
    )) as unknown as PinnedRequestFn,
): FetchLike {
  return (rawUrl, init) =>
    new Promise((resolve, reject) => {
      const url = new URL(rawUrl)
      const pinned = init.address
      const req = requestFn(
        url,
        {
          method: init.method ?? "GET",
          signal: init.signal,
          headers: {
            accept: "text/html,application/xhtml+xml,application/json,text/plain;q=0.9",
            "accept-encoding": "identity",
            "user-agent": "epicy-web/0.2",
            ...init.headers,
          },
          ...(pinned
            ? {
                lookup: ((_hostname, options, callback) => {
                  const family = isIP(pinned)
                  if (family === 0) return callback(new Error("pinned address is not an IP"), "")
                  if (options.all) callback(null, [{ address: pinned, family }])
                  else callback(null, pinned, family)
                }) as LookupFunction,
              }
            : {}),
        },
        (res) => {
          const headers = new Headers()
          for (const [key, value] of Object.entries(res.headers)) {
            if (typeof value === "string") headers.set(key, value)
            else if (Array.isArray(value)) headers.set(key, value.join(", "))
          }
          const status = res.statusCode ?? 502
          const nullBody = status === 204 || status === 205 || status === 304
          const body = nullBody ? null : (Readable.toWeb(res.stream) as ReadableStream<Uint8Array>)
          resolve(new Response(body, { status, headers }))
        },
      )
      req.on("error", reject)
      if (init.body !== undefined) req.write(init.body)
      req.end()
    })
}

/** Fetch one page over HTTPS. Every redirect hop is validated and pinned again before it is requested. */
export async function fetchPage(rawUrl: string, deps: FetchDeps): Promise<FetchedPage> {
  const timeout = AbortSignal.timeout(deps.timeoutMs)
  const signal = deps.signal ? AbortSignal.any([timeout, deps.signal]) : timeout
  const requested = parseAllowedUrl(rawUrl)
  let url = requested

  for (let hop = 0; ; hop++) {
    // Asked before any DNS lookup, so a refused host is never even resolved.
    const refusal = hop > 0 ? deps.allowRedirect?.(url.href) : undefined
    if (refusal !== undefined) throw new Error(`redirect refused: ${refusal}`)
    const address = await assertPublicHost(url, deps.lookup)
    const response = await deps.fetch(url.href, { redirect: "manual", signal, address })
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
    const extracted = kind === "html" ? extractArticle(text, url.href) : undefined
    const body = extracted ? extracted.body : text
    const links: PageLink[] = extracted?.links ?? []
    return {
      requestedUrl: requested.href,
      finalUrl: url.href,
      fetchedAt: (deps.now?.() ?? new Date()).toISOString(),
      contentType,
      truncated,
      body,
      links,
    }
  }
}

/** Validates every resolved address and returns the public address to connect to. */
async function assertPublicHost(url: URL, lookup: LookupLike): Promise<string> {
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1")
  const literal = isIP(host) !== 0
  if (!literal && isBlockedHostname(host)) throw new Error(`host ${host} is not allowed`)
  const addresses = literal ? [host] : await lookup(host)
  if (addresses.length === 0) throw new Error(`no addresses found for ${host}`)
  const blocked = addresses.find(isBlockedAddress)
  if (blocked !== undefined) throw new Error(`address ${blocked} for ${host} is not allowed`)
  return addresses[0]!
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

// Re-exported for tests that exercise plain HTML conversion without a network response.
export { htmlToMarkdown }
