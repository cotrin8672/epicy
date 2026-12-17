import { randomUUID } from "node:crypto"
import { rm } from "node:fs/promises"
import { performance } from "node:perf_hooks"
import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent"
import { loadConfig } from "@internal/config"
import { type Events, sameScope, scopeFrom } from "@internal/contracts"
import { type Static, Type } from "typebox"
import { classifyOutcome } from "./domain/outcome.ts"
import type { TelemetryRecord } from "./domain/records.ts"
import { formatSummary, summarize } from "./domain/summary.ts"
import {
  createJsonlQueue,
  type JsonlQueue,
  pruneOldFiles,
  telemetryDir,
  telemetryFile,
} from "./store.ts"

const schema = Type.Object(
  { enabled: Type.Boolean(), retentionDays: Type.Integer({ minimum: 1 }) },
  { additionalProperties: false },
)
type Config = Static<typeof schema>
const defaults: Config = { enabled: true, retentionDays: 14 }

type PendingTool = { startedAt: number; called: boolean; ran: boolean }

const tokenOrNull = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null

export default function telemetry(pi: ExtensionAPI) {
  let enabled = false
  let anonId = ""
  let file = ""
  let queue: JsonlQueue | undefined
  let records: TelemetryRecord[] = []
  let turn = 0
  let unsubscribe: (() => void) | undefined
  const pending = new Map<string, PendingTool>()

  const record = (entry: TelemetryRecord): void => {
    records.push(entry)
    queue?.append(entry)
  }

  pi.on("session_start", (_event, ctx) => {
    const { config, diagnostics } = loadConfig(ctx, "telemetry", schema, defaults)
    for (const message of diagnostics) ctx.ui.notify(message, "warning")
    enabled = config?.enabled === true
    if (!config || !enabled) return

    anonId = randomUUID()
    const agentDir = getAgentDir()
    file = telemetryFile(agentDir, anonId)
    queue = createJsonlQueue(file)
    records = []
    turn = 0
    pending.clear()
    // Retention runs off the model path; failures leave the files alone.
    void pruneOldFiles(telemetryDir(agentDir), config.retentionDays, Date.now())
    // Subagent requests reach us as events from pi-subagents (optional; nothing breaks without it).
    const scope = scopeFrom(ctx)
    unsubscribe = pi.events.on("harness.v1.child", (data) => {
      const child = data as Events["harness.v1.child"]
      if (!sameScope(child, scope)) return
      const { role, requests, elapsedMs, outcome } = child
      record({ v: 1, kind: "child", anonId, turn, role, requests, elapsedMs, outcome })
    })
  })

  pi.on("tool_execution_start", (event) => {
    if (enabled)
      pending.set(event.toolCallId, { startedAt: performance.now(), called: false, ran: false })
  })

  // `tool_call` runs only for valid calls, so a call that never reached it was rejected by Pi.
  pi.on("tool_call", (event) => {
    const entry = pending.get(event.toolCallId)
    if (entry) entry.called = true
  })

  // `tool_result` runs only for calls that executed; blocked and aborted calls skip it.
  pi.on("tool_result", (event) => {
    const entry = pending.get(event.toolCallId)
    if (entry) entry.ran = true
  })

  pi.on("tool_execution_end", (event, ctx) => {
    if (!enabled) return
    const entry = pending.get(event.toolCallId)
    pending.delete(event.toolCallId)
    const startedAt = entry?.startedAt ?? performance.now()
    record({
      v: 1,
      kind: "tool",
      anonId,
      turn,
      tool: event.toolName,
      origin: event.parentToolCallId ? "nested" : "direct",
      durationMs: Math.round(performance.now() - startedAt),
      outcome: classifyOutcome({
        isError: event.isError,
        called: entry?.called ?? false,
        ran: entry?.ran ?? false,
        aborted: ctx.signal?.aborted === true,
      }),
    })
  })

  pi.on("message_end", (event) => {
    if (!enabled || event.message.role !== "assistant") return
    turn += 1
    const usage = event.message.usage
    record({
      v: 1,
      kind: "usage",
      anonId,
      turn,
      input: tokenOrNull(usage?.input),
      output: tokenOrNull(usage?.output),
      cacheRead: tokenOrNull(usage?.cacheRead),
      cacheWrite: tokenOrNull(usage?.cacheWrite),
    })
  })

  pi.on("turn_end", () => {
    void queue?.flush()
  })

  pi.on("session_shutdown", async () => {
    unsubscribe?.()
    await queue?.flush()
    queue = undefined
  })

  pi.registerCommand("hstats", {
    description: "Show this session's telemetry summary, or /hstats clear to delete it",
    handler: async (args, ctx) => {
      if (!enabled) {
        ctx.ui.notify("pi-telemetry is disabled (plugins.telemetry)", "info")
        return
      }
      if (args.trim() === "clear") {
        // Flush first so a buffered batch cannot recreate the file after it is deleted.
        await queue?.flush()
        await rm(file, { force: true }).catch(() => undefined)
        records = []
        ctx.ui.notify("pi-telemetry: deleted this session's records", "info")
        return
      }
      const dropped = queue?.dropped() ?? 0
      const note = dropped > 0 ? `\n(${dropped} records could not be written to disk)` : ""
      ctx.ui.notify(formatSummary(summarize(records)) + note, "info")
    },
  })
}
