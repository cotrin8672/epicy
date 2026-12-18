/** Growth floor in tokens per turn, and the stand-in until there are enough samples. */
const MIN_GROWTH = 1024
const DEFAULT_GROWTH = 4096
const MIN_SAMPLES = 4

/** 75th percentile (nearest rank) of the positive per-turn growth, at least 1024; 4096 until 4 samples. */
export function growthP75(samples: readonly number[]): number {
  const positive = samples.filter((value) => value > 0).sort((a, b) => a - b)
  if (positive.length < MIN_SAMPLES) return DEFAULT_GROWTH
  return Math.max(MIN_GROWTH, positive[Math.ceil(0.75 * positive.length) - 1]!)
}

/** A tool result: estimated tokens, age in turns, protection flags, and its replacement stub. */
export type ToolResultSample = {
  id?: string | undefined
  tokens: number
  age: number
  protected?: boolean | undefined
  duplicate?: boolean | undefined
  stubTokens: number
  stubText?: string | undefined
}

export type MaskTarget = {
  id: string
  age: number
  stubText: string
  tokens: number
  stubTokens: number
  duplicate: boolean
}

/**
 * Plan a batch of masks: keep the current turn and the newest keepRecentTokens of tool output,
 * skip protected results, subtract the actual stub size, and prefer duplicate outputs first.
 */
export function planMasks(
  samples: readonly ToolResultSample[],
  keepRecentTokens: number,
): { saved: number; targets: MaskTarget[] } {
  let kept = 0
  let saved = 0
  const targets: MaskTarget[] = []
  for (const sample of [...samples].sort((a, b) => a.age - b.age)) {
    if (sample.age === 0 || kept < keepRecentTokens) {
      kept += sample.tokens
      continue
    }
    if (sample.protected) continue
    const freed = Math.max(0, sample.tokens - sample.stubTokens)
    if (freed === 0) continue
    saved += freed
    if (sample.id !== undefined && sample.stubText !== undefined) {
      targets.push({
        id: sample.id,
        age: sample.age,
        stubText: sample.stubText,
        tokens: sample.tokens,
        stubTokens: sample.stubTokens,
        duplicate: sample.duplicate === true,
      })
    }
  }
  // Duplicates first, then oldest results first (plan ch.09: trim the oldest logs/results).
  targets.sort((a, b) => Number(b.duplicate) - Number(a.duplicate) || b.age - a.age)
  return { saved, targets }
}

/**
 * Choose the smallest prefix of targets (duplicates already come first) whose net savings meet
 * the threshold; apply mode masks only this batch, not every old result.
 */
export function selectTargets(
  targets: readonly MaskTarget[],
  needed: number,
): { targets: MaskTarget[]; saved: number } {
  if (needed <= 0) return { targets: [], saved: 0 }
  const selected: MaskTarget[] = []
  let saved = 0
  for (const target of targets) {
    if (saved >= needed) break
    selected.push(target)
    saved += Math.max(0, target.tokens - target.stubTokens)
  }
  return { targets: selected, saved }
}

/** Net tokens freed by trimming old tool results. */
export function reclaimableTokens(
  samples: readonly ToolResultSample[],
  keepRecentTokens: number,
): number {
  return planMasks(samples, keepRecentTokens).saved
}
