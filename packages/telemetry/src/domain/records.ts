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
  startupMs?: number | undefined
  tokens?: Tokens | undefined
}

/** One context plugin decision (shadow or apply). */
export type ContextRecord = RecordBase & {
  kind: "context"
  verdict: string
  mode: "shadow" | "apply"
  before: number
  reclaimable: number
  estimatedError: number | null
}

/** One masking batch (shadow candidate or actual apply). */
export type MaskRecord = RecordBase & {
  kind: "mask"
  mode: "shadow" | "apply"
  before: number
  saved: number
  reason: string
}

/** One Pi compaction lifecycle transition. */
export type CompactionRecord = RecordBase & {
  kind: "compaction"
  event: "start" | "success" | "failed"
}

/** One guard decision (counts allow / ask / deny and direct / nested). */
export type GuardRecord = RecordBase & {
  kind: "guard"
  tool: string
  verdict: "allow" | "ask" | "deny"
  origin: Origin
}

/** One web tool operation: latency, outcome, cache hit and sizes. */
export type WebRecord = RecordBase & {
  kind: "web"
  op: "search" | "fetch" | "find"
  outcome: "ok" | "error" | "rate_limited"
  durationMs: number
  cacheHit: boolean
  fetchedBytes: number | null
  returnedBytes: number
}

export type TelemetryRecord =
  | ToolRecord
  | UsageRecord
  | ChildRecord
  | ContextRecord
  | MaskRecord
  | CompactionRecord
  | GuardRecord
  | WebRecord
