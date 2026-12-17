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

const CHARS_PER_TOKEN = 4
/** Cost of the one-line stub that replaces a trimmed result. */
export const STUB_TOKENS = 32

/** A tool result: its text size and how many turns old it is (0 = the newest). */
export type ToolResultSample = { chars: number; age: number }

/**
 * Net tokens freed by trimming old tool results: everything outside the protected window (the
 * newest `keepRecentTokens` of tool output and the last `leadTurns` turns), minus one stub each.
 */
export function reclaimableTokens(
  samples: readonly ToolResultSample[],
  keepRecentTokens: number,
  leadTurns: number,
): number {
  let kept = 0
  let saved = 0
  for (const sample of [...samples].sort((a, b) => a.age - b.age)) {
    const tokens = Math.ceil(sample.chars / CHARS_PER_TOKEN)
    if (sample.age < leadTurns || kept < keepRecentTokens) kept += tokens
    else saved += Math.max(0, tokens - STUB_TOKENS)
  }
  return saved
}
