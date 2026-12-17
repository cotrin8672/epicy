/** Origin of a tool call: issued by the model, or by another tool (for example codemode). */
export type Origin = "direct" | "nested"

/** How a finalized tool call ended. */
export type Outcome = "ok" | "error" | "blocked" | "aborted"

/** Token counts of one assistant response. `null` means the provider did not report the value. */
export type Tokens = {
  input: number | null
  output: number | null
  cacheRead: number | null
  cacheWrite: number | null
}

type RecordBase = {
  v: 1
  /** Random id of this session runtime. Never derived from the user, machine or project. */
  anonId: string
  /** 1-based index of the turn (assistant response) the record belongs to. */
  turn: number
}

/** One finalized tool execution. Carries no arguments, paths, commands or output. */
export type ToolRecord = RecordBase & {
  kind: "tool"
  tool: string
  origin: Origin
  durationMs: number
  outcome: Outcome
}

/** One assistant response and the tokens it used. */
export type UsageRecord = RecordBase & Tokens & { kind: "usage" }

/** One finished subagent (from pi-subagents' harness.v1.child): its own model requests and time. */
export type ChildRecord = RecordBase & {
  kind: "child"
  role: string
  requests: number
  elapsedMs: number
  outcome: string
}

export type TelemetryRecord = ToolRecord | UsageRecord | ChildRecord
