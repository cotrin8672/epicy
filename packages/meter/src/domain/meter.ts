export type MeterInput = {
  /** Estimated context tokens; null or undefined when unknown. */
  tokens?: number | null | undefined
  contextWindow?: number | undefined
  turn: number
  elapsedMs: number
  /** Running background jobs; undefined when no shell plugin reported it. */
  jobs?: number | undefined
}

function formatTokens(tokens: number): string {
  return tokens < 1000 ? String(tokens) : `${Math.round(tokens / 1000)}k`
}

function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(seconds / 60)
  return minutes === 0 ? `${seconds}s` : `${minutes}m${seconds % 60}s`
}

/** `[ctx ~54k/128k | turn 23 | elapsed 8m12s | jobs 2]`. Unknown values are omitted, never faked. */
export function formatMeter({ tokens, contextWindow, turn, elapsedMs, jobs }: MeterInput): string {
  const parts: string[] = []
  if (tokens != null) {
    const limit = contextWindow ? `/${formatTokens(contextWindow)}` : ""
    parts.push(`ctx ~${formatTokens(tokens)}${limit}`)
  }
  parts.push(`turn ${turn}`, `elapsed ${formatElapsed(elapsedMs)}`)
  if (jobs !== undefined) parts.push(`jobs ${jobs}`)
  return `[${parts.join(" | ")}]`
}

/** A meter goes to the model only when the model will naturally continue (tool results exist). */
export function shouldAppend(
  outcome: "completed" | "aborted" | "error",
  toolResults: number,
  alreadyAppended: boolean,
): boolean {
  return outcome === "completed" && toolResults > 0 && !alreadyAppended
}
