/** Tells a child `pi` that it is a subagent, so it never registers spawn_subagent (no recursion). */
export const SUBAGENT_ENV = "EPICY_SUBAGENT"

export type ChildStatus = "completed" | "partial" | "cancelled" | "failed"
export type ChildOutput = {
  text: string
  requests: number
  stopReason: string | undefined
  aborted: boolean
}

/** The positional prompt; the task itself is piped on stdin, which Pi puts in front of it. */
export const CHILD_PROMPT = "Do the task above and report as instructed."

/**
 * The child's command line: a fresh non-interactive `pi` in JSON mode with only the persona's tools
 * and instructions and no saved session. The task is NOT an argument: Pi reads arguments starting
 * with "@" as file attachments, so the caller pipes the task on stdin instead.
 */
export function buildChildArgs(input: {
  entry: string
  tools: readonly string[]
  instructions: string
  model?: string | undefined
  thinking?: string | undefined
  /** Skip AGENTS.md and other context files (web research must not see project instructions). */
  noContextFiles?: boolean
}): string[] {
  const args = [
    input.entry,
    "--mode",
    "json",
    "-p",
    "--no-session",
    "--tools",
    input.tools.join(","),
    "--append-system-prompt",
    input.instructions,
  ]
  if (input.noContextFiles) args.push("--no-context-files")
  // --model accepts provider/id with an optional :thinking suffix (docs/cli.md).
  if (input.model)
    args.push("--model", input.thinking ? `${input.model}:${input.thinking}` : input.model)
  else if (input.thinking) args.push("--thinking", input.thinking)
  args.push("--", CHILD_PROMPT)
  return args
}

/**
 * Read the JSONL stream of `pi --mode json` (docs/json.md). Only `message_end` is authoritative:
 * each assistant message is one model request, and the last one is the child's answer.
 */
export function parseChildOutput(jsonl: string): ChildOutput {
  const output: ChildOutput = { text: "", requests: 0, stopReason: undefined, aborted: false }
  for (const line of jsonl.split("\n")) {
    let record: {
      type?: unknown
      aborted?: unknown
      message?: { role?: unknown; content?: unknown; stopReason?: unknown }
    }
    try {
      record = JSON.parse(line)
    } catch {
      continue
    }
    if (record?.type === "agent_settled" && record.aborted === true) output.aborted = true
    if (record?.type !== "message_end" || record.message?.role !== "assistant") continue
    output.requests++
    const content = Array.isArray(record.message.content) ? record.message.content : []
    // Text blocks only: thinking and tool calls are not the answer.
    output.text = content
      .map((block: { type?: unknown; text?: unknown }) =>
        block?.type === "text" && typeof block.text === "string" ? block.text : "",
      )
      .join("")
    output.stopReason =
      typeof record.message.stopReason === "string" ? record.message.stopReason : undefined
  }
  return output
}

/** Outcome of one child. An answer without a clean finish is "partial": the parent still gets it. */
export function childStatus(
  output: ChildOutput,
  run: { exitCode: number; cancelled: boolean },
): ChildStatus {
  if (run.cancelled || output.aborted) return "cancelled"
  if (output.text.trim() === "") return "failed"
  return run.exitCode === 0 && output.stopReason !== "length" ? "completed" : "partial"
}
