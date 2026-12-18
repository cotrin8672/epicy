import type { TelemetryRecord, Tokens } from "./records.ts"

export type GuardSummary = {
  allow: number
  ask: number
  deny: number
  direct: number
  nested: number
}

export type WebSummary = {
  ops: number
  searchMs: number
  searchOk: number
  searchErrors: number
  fetchOk: number
  fetchErrors: number
  cacheHits: number
  rateLimited: number
  fetchedBytes: number | null
  returnedBytes: number
}

export type ContextSummary = {
  decisions: number
  candidates: number
  masks: number
  shadowMasks: number
  saved: number
  compactions: number
  maxEstimatedError: number | null
}

export type Summary = {
  /** Model requests of this session (one per assistant response). */
  requests: number
  /** Model requests made by subagents; parent + child = all requests (plan ch.03). */
  childRequests: number
  /** Wall time the subagents ran, summed (they may overlap the parent's time). */
  childMs: number
  /** Subagent tokens, kept apart from parent usage so they are never double counted. */
  childTokens: Tokens
  toolCalls: { total: number; direct: number; nested: number }
  /** Sum of tool execution time in milliseconds. */
  toolMs: number
  /** Token sums. `null` when no record reported the value. */
  tokens: Tokens
  guard: GuardSummary
  web: WebSummary
  context: ContextSummary
}

const TOKEN_KEYS = ["input", "output", "cacheRead", "cacheWrite"] as const

function emptyTokens(): Tokens {
  return { input: null, output: null, cacheRead: null, cacheWrite: null }
}

export function createSummary(): Summary {
  return {
    requests: 0,
    childRequests: 0,
    childMs: 0,
    childTokens: emptyTokens(),
    toolCalls: { total: 0, direct: 0, nested: 0 },
    toolMs: 0,
    tokens: emptyTokens(),
    guard: { allow: 0, ask: 0, deny: 0, direct: 0, nested: 0 },
    web: {
      ops: 0,
      searchMs: 0,
      searchOk: 0,
      searchErrors: 0,
      fetchOk: 0,
      fetchErrors: 0,
      cacheHits: 0,
      rateLimited: 0,
      fetchedBytes: null,
      returnedBytes: 0,
    },
    context: {
      decisions: 0,
      candidates: 0,
      masks: 0,
      shadowMasks: 0,
      saved: 0,
      compactions: 0,
      maxEstimatedError: null,
    },
  }
}

function addTokensInto(target: Tokens, source: Tokens): void {
  for (const key of TOKEN_KEYS) {
    const value = source[key]
    if (value !== null) target[key] = (target[key] ?? 0) + value
  }
}

/** Fold one record into an existing summary (used incrementally by the plugin). */
export function addRecord(summary: Summary, record: TelemetryRecord): void {
  if (record.kind === "tool") {
    summary.toolCalls.total += 1
    summary.toolCalls[record.origin] += 1
    summary.toolMs += record.durationMs
    return
  }
  if (record.kind === "child") {
    summary.childRequests += record.requests
    summary.childMs += record.elapsedMs
    if (record.tokens) addTokensInto(summary.childTokens, record.tokens)
    return
  }
  if (record.kind === "usage") {
    summary.requests += 1
    // `null` means unknown, not zero: unknown values are skipped and an all-unknown sum stays `null`.
    addTokensInto(summary.tokens, record)
    return
  }
  if (record.kind === "guard") {
    summary.guard[record.verdict] += 1
    summary.guard[record.origin] += 1
    return
  }
  if (record.kind === "web") {
    const web = summary.web
    web.ops += 1
    if (record.cacheHit) web.cacheHits += 1
    if (record.outcome === "rate_limited") web.rateLimited += 1
    web.returnedBytes += record.returnedBytes
    if (record.fetchedBytes !== null)
      web.fetchedBytes = (web.fetchedBytes ?? 0) + record.fetchedBytes
    if (record.op === "search") {
      web.searchMs += record.durationMs
      if (record.outcome === "ok") web.searchOk += 1
      else web.searchErrors += 1
    } else if (record.op === "fetch") {
      if (record.outcome === "ok") web.fetchOk += 1
      else web.fetchErrors += 1
    }
    return
  }
  if (record.kind === "context") {
    const ctx = summary.context
    ctx.decisions += 1
    if (record.verdict === "candidate") ctx.candidates += 1
    if (record.estimatedError !== null)
      ctx.maxEstimatedError = Math.max(ctx.maxEstimatedError ?? 0, record.estimatedError)
    return
  }
  if (record.kind === "mask") {
    const ctx = summary.context
    if (record.mode === "shadow") ctx.shadowMasks += 1
    else {
      ctx.masks += 1
      ctx.saved += record.saved
    }
  }
  if (record.kind === "compaction" && record.event === "success") {
    summary.context.compactions += 1
  }
}

export function summarize(records: readonly TelemetryRecord[]): Summary {
  const summary = createSummary()
  for (const record of records) addRecord(summary, record)
  return summary
}

const show = (value: number | null): string => (value === null ? "unknown" : String(value))

function formatTokens(tokens: Tokens): string {
  return `input ${show(tokens.input)}, output ${show(tokens.output)}, cache read ${show(tokens.cacheRead)}, cache write ${show(tokens.cacheWrite)}`
}

/** One-block summary for `/hstats`. */
export function formatSummary(summary: Summary): string {
  const { toolCalls, tokens, guard, web, context } = summary
  const lines = [
    `requests: ${summary.requests + summary.childRequests} (this session ${summary.requests}, subagents ${summary.childRequests})`,
    `tool calls: ${toolCalls.total} (direct ${toolCalls.direct}, nested ${toolCalls.nested})`,
    `tool time: ${Math.round(summary.toolMs)} ms`,
    `tokens: ${formatTokens(tokens)}`,
  ]
  if (summary.childRequests > 0) {
    lines.push(
      `subagents: ${summary.childRequests} requests, ${Math.round(summary.childMs)} ms, ${formatTokens(summary.childTokens)}`,
    )
  }
  if (guard.allow + guard.ask + guard.deny > 0) {
    lines.push(
      `guard: allow ${guard.allow}, ask ${guard.ask}, deny ${guard.deny} (direct ${guard.direct}, nested ${guard.nested})`,
    )
  }
  if (web.ops > 0) {
    const searchAvg =
      web.searchOk + web.searchErrors > 0
        ? Math.round(web.searchMs / (web.searchOk + web.searchErrors))
        : 0
    lines.push(
      `web: ${web.ops} ops (search ok ${web.searchOk}/err ${web.searchErrors}, avg ${searchAvg} ms; fetch ok ${web.fetchOk}/err ${web.fetchErrors}), ` +
        `cache hits ${web.cacheHits}, rate limited ${web.rateLimited}, fetched ${web.fetchedBytes === null ? "unknown" : web.fetchedBytes} bytes, returned ${web.returnedBytes} bytes`,
    )
  }
  if (context.decisions > 0 || context.masks > 0 || context.compactions > 0) {
    lines.push(
      `context: ${context.decisions} decisions, ${context.candidates} candidates, ${context.masks} masks (${context.shadowMasks} shadow), ` +
        `saved ${context.saved} tokens, compactions ${context.compactions}, max estimate error ${context.maxEstimatedError === null ? "unknown" : context.maxEstimatedError}`,
    )
  }
  return lines.join("\n")
}
