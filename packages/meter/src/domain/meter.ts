/** `/hmeter <TAB>`: delivery modes starting with what is typed. */
export function meterCompletions(
  prefix: string,
): { value: string; label: string; description: string }[] | null {
  const modes = [
    { value: "model", label: "model", description: "Hidden line for the model after tool results" },
    { value: "tui", label: "tui", description: "Status bar only; the model sees nothing" },
    { value: "off", label: "off", description: "No meter" },
  ]
  const found = modes.filter((item) => item.value.startsWith(prefix.toLowerCase()))
  return found.length > 0 && !/\s/.test(prefix) ? found : null
}

export type AgentsInfo = { running: number; max: number }

export type MeterInput = {
  /** Estimated context tokens; null or undefined when unknown. */
  tokens?: number | null | undefined
  contextWindow?: number | undefined
  turn: number
  elapsedMs: number
  /** Running background jobs; undefined when no shell plugin reported it. */
  jobs?: number | undefined
  /** Running subagents; undefined when none reported it. */
  agents?: AgentsInfo | undefined
  /** Turns left before Pi's compaction threshold when it is close. */
  turnsRemaining?: number | undefined
}

function formatTokens(tokens: number): string {
  return tokens < 1000 ? String(tokens) : `${Math.round(tokens / 1000)}k`
}

function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(seconds / 60)
  return minutes === 0 ? `${seconds}s` : `${minutes}m${seconds % 60}s`
}

function contextPart(
  tokens: number | null | undefined,
  contextWindow: number | undefined,
): string | undefined {
  if (tokens == null) return undefined
  if (contextWindow !== undefined && contextWindow > 0)
    return `Context ${Math.round((tokens / contextWindow) * 100)}%`
  return `Context ~${formatTokens(tokens)}`
}

/**
 * `Context 42% · 8m12s · 23 turns · Agents 2/2` (plan v0.2) or, near compaction,
 * `Context 86% · ~3 turns remaining`. Unknown values are omitted, never faked.
 */
export function formatMeter({
  tokens,
  contextWindow,
  turn,
  elapsedMs,
  jobs,
  agents,
  turnsRemaining,
}: MeterInput): string {
  const parts: string[] = []
  const context = contextPart(tokens, contextWindow)
  if (context !== undefined) parts.push(context)
  if (turnsRemaining !== undefined && context !== undefined) {
    parts.push(`~${turnsRemaining} turns remaining`)
  } else {
    parts.push(formatElapsed(elapsedMs), `${turn} turns`)
  }
  if (agents !== undefined && agents.running > 0)
    parts.push(`Agents ${agents.running}/${agents.max}`)
  if (jobs !== undefined) parts.push(`Jobs ${jobs}`)
  return parts.join(" · ")
}

/** A meter goes to the model only when the model will naturally continue (tool results exist). */
export function shouldAppend(
  outcome: "completed" | "aborted" | "error",
  toolResults: number,
  alreadyAppended: boolean,
): boolean {
  return outcome === "completed" && toolResults > 0 && !alreadyAppended
}

/** 75th percentile of positive growth, floor 1024, 4096 until four samples. */
export function growthP75(samples: readonly number[]): number {
  const positive = samples.filter((value) => value > 0).sort((a, b) => a - b)
  if (positive.length < 4) return 4096
  return Math.max(1024, positive[Math.ceil(0.75 * positive.length) - 1]!)
}

/** Turns left before the compaction threshold, when the dynamic trigger is already near. */
export function nearCompaction(input: {
  usedTokens: number | null
  windowTokens: number | undefined
  reserveTokens: number
  growth: number
  compactionEnabled: boolean
}): number | undefined {
  const { usedTokens, windowTokens, reserveTokens, growth, compactionEnabled } = input
  if (!compactionEnabled || usedTokens === null || windowTokens === undefined) return undefined
  const limit = windowTokens - reserveTokens
  if (limit <= 0) return undefined
  const headroom = limit - usedTokens
  const trigger = Math.min(3 * growth, 0.2 * limit)
  if (headroom <= 0 || headroom > trigger) return undefined
  return Math.max(1, Math.ceil(headroom / growth))
}
