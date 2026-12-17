import type { Outcome } from "./records.ts"

export type OutcomeInput = {
  /** The finalized result was an error. */
  isError: boolean
  /** The tool really executed (`tool_result` fired). */
  ran: boolean
  /** The agent abort signal was set when the call ended. */
  aborted: boolean
  /** Text of the finalized result. */
  text: string
}

// Pi's own messages for calls it rejects before running them (unknown tool, invalid arguments).
// shortcut: matched by text, which is pinned by the contract tests for the Pi version in the catalog;
// upgrade if Pi ever exposes the rejection reason as data.
const REJECTED_BY_PI = /^(Tool \S+ not found|Validation failed for tool )/

/**
 * A call that ran is ok or error. A call that never ran was aborted, rejected by Pi (error), or
 * blocked by an extension such as pi-guard. `tool_call` is not used to tell these apart: when an
 * earlier extension blocks, later extensions never see the call at all.
 */
export function classifyOutcome(input: OutcomeInput): Outcome {
  if (input.aborted && input.isError) return "aborted"
  if (input.ran) return input.isError ? "error" : "ok"
  return REJECTED_BY_PI.test(input.text) ? "error" : "blocked"
}
