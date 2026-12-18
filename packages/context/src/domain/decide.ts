/**
 * Phase B (plan ch.09): is a batch of old tool results worth trimming before Pi compaction?
 * Pure: every input is a number the caller already knows.
 */

export type Verdict = "none" | "delegate" | "insufficient" | "candidate"

export type DecisionInput = {
  /** W: the model's context window; undefined when unknown. */
  windowTokens: number | undefined
  /** R: the resolved compaction reserveTokens. */
  reserveTokens: number
  /** U: estimated context tokens now; null when unknown. */
  usedTokens: number | null
  /** G: p75 of the positive per-turn growth. */
  growth: number
  /** S: net tokens a batch of old tool results could free. */
  reclaimable: number
  /** Tokens Pi keeps verbatim when compacting; the protected window must fit under T. */
  keepRecentTokens: number
  /** Start looking when the threshold is about this many turns of growth away. */
  leadTurns: number
  /** How many turns of growth the savings must buy back. */
  minSavedTurns: number
  compactionEnabled: boolean
  compacting: boolean
  appliedThisEpoch: number
  maxBatchesPerEpoch: number
}

export type Decision = {
  verdict: Verdict
  reason: string
  /** T = W - R */
  limit: number | null
  /** H = T - U */
  headroom: number | null
  /** min(leadTurns * G, 0.2T): do nothing while the headroom is larger. */
  trigger: number | null
  /** max(minSavedTurns * G, 0.05T): smaller savings are not worth a batch. */
  needed: number | null
  growth: number
  reclaimable: number
}

export function decide(input: DecisionInput): Decision {
  const { windowTokens, usedTokens, growth, reclaimable } = input
  const limit = windowTokens === undefined ? null : windowTokens - input.reserveTokens
  const headroom = limit === null || usedTokens === null ? null : limit - usedTokens
  const trigger = limit === null ? null : Math.min(input.leadTurns * growth, 0.2 * limit)
  const needed = limit === null ? null : Math.max(input.minSavedTurns * growth, 0.05 * limit)
  const result = (verdict: Verdict, reason: string): Decision => ({
    verdict,
    reason,
    limit,
    headroom,
    trigger,
    needed,
    growth,
    reclaimable,
  })

  if (!input.compactionEnabled) return result("none", "compaction is disabled")
  if (input.compacting) return result("none", "compaction is running")
  if (limit === null || headroom === null || trigger === null || needed === null) {
    return result("none", "window or usage unknown")
  }
  if (limit <= input.keepRecentTokens)
    return result("delegate", "protected window does not fit; left to compaction")
  if (headroom <= 0) return result("delegate", "at the compaction threshold; left to compaction")
  if (headroom > trigger)
    return result("none", `threshold is more than ~${input.leadTurns} turns away`)
  if (reclaimable < needed) return result("insufficient", "savings would not buy back enough turns")
  if (input.appliedThisEpoch >= input.maxBatchesPerEpoch)
    return result("none", "batch limit for this compaction epoch")
  return result("candidate", "trim old tool results")
}
