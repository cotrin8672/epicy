import type { TelemetryRecord, Tokens } from "./records.ts"

export type Summary = {
  /** Model requests of this session (one per assistant response). */
  requests: number
  /** Model requests made by subagents; parent + child = all requests (plan ch.03). */
  childRequests: number
  /** Wall time the subagents ran, summed (they may overlap the parent's time). */
  childMs: number
  toolCalls: { total: number; direct: number; nested: number }
  /** Sum of tool execution time in milliseconds. */
  toolMs: number
  /** Token sums. `null` when no record reported the value. */
  tokens: Tokens
}

const TOKEN_KEYS = ["input", "output", "cacheRead", "cacheWrite"] as const

export function summarize(records: readonly TelemetryRecord[]): Summary {
  const summary: Summary = {
    requests: 0,
    childRequests: 0,
    childMs: 0,
    toolCalls: { total: 0, direct: 0, nested: 0 },
    toolMs: 0,
    tokens: { input: null, output: null, cacheRead: null, cacheWrite: null },
  }
  for (const record of records) {
    if (record.kind === "tool") {
      summary.toolCalls.total += 1
      summary.toolCalls[record.origin] += 1
      summary.toolMs += record.durationMs
      continue
    }
    if (record.kind === "child") {
      summary.childRequests += record.requests
      summary.childMs += record.elapsedMs
      continue
    }
    summary.requests += 1
    // `null` means unknown, not zero: unknown values are skipped and an all-unknown sum stays `null`.
    for (const key of TOKEN_KEYS) {
      const value = record[key]
      if (value !== null) summary.tokens[key] = (summary.tokens[key] ?? 0) + value
    }
  }
  return summary
}

const show = (value: number | null): string => (value === null ? "unknown" : String(value))

/** One-block summary for `/hstats`. */
export function formatSummary(summary: Summary): string {
  const { toolCalls, tokens } = summary
  return [
    `requests: ${summary.requests + summary.childRequests} (this session ${summary.requests}, subagents ${summary.childRequests})`,
    `tool calls: ${toolCalls.total} (direct ${toolCalls.direct}, nested ${toolCalls.nested})`,
    `tool time: ${Math.round(summary.toolMs)} ms`,
    `tokens: input ${show(tokens.input)}, output ${show(tokens.output)}, ` +
      `cache read ${show(tokens.cacheRead)}, cache write ${show(tokens.cacheWrite)}`,
  ].join("\n")
}
