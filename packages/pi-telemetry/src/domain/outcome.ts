import type { Outcome } from "./records.ts"

export type OutcomeInput = {
  /** The finalized result was an error. */
  isError: boolean
  /** The `tool_call` hook ran, so a handler was able to block the call. */
  called: boolean
  /** The tool really executed (`tool_result` fired). */
  ran: boolean
  /** The agent abort signal was set when the call ended. */
  aborted: boolean
}

/**
 * Pi runs `tool_call` only for valid calls, and `tool_result` only for calls that executed.
 * A call that never ran but did reach `tool_call` was blocked or aborted; anything else
 * (unknown tool, invalid arguments) is an error.
 */
export function classifyOutcome(input: OutcomeInput): Outcome {
  if (input.ran) return input.isError ? "error" : "ok"
  if (!input.called) return "error"
  return input.aborted ? "aborted" : "blocked"
}
