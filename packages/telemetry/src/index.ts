import { randomUUID } from "node:crypto"
import { rm } from "node:fs/promises"
import { performance } from "node:perf_hooks"
import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent"
import { loadConfig } from "@internal/config"
import { type Events, type Scope, scopeFrom } from "@internal/contracts"
import { type Static, Type } from "typebox"
import { statsCompletions } from "./domain/commands.ts"
import { classifyOutcome } from "./domain/outcome.ts"
import type { TelemetryRecord } from "./domain/records.ts"
import { RingBuffer } from "./domain/ring.ts"
import { addRecord, createSummary, formatSummary, type Summary } from "./domain/summary.ts"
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

/** Detailed in-memory history is a ring buffer; full history is on disk; totals stay incremental. */
const DETAIL_RECORDS = 1000

type PendingTool = { startedAt: number; ran: boolean }

const tokenOrNull = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null

export default function telemetry(pi: ExtensionAPI) {
  let enabled = false
  let anonId = ""
  let file = ""
  let queue: JsonlQueue | undefined
  let summary: Summary = createSummary()
  const details = new RingBuffer<TelemetryRecord>(DETAIL_RECORDS)
  let turn = 0
  let unsubscribes: (() => void)[] = []
  const pending = new Map<string, PendingTool>()

  const record = (entry: TelemetryRecord): void => {
    addRecord(summary, entry)
    details.push(entry)
    queue?.append(entry)
  }

  pi.on("session_start", (_event, ctx) => {
    for (const unsubscribe of unsubscribes.splice(0)) unsubscribe()
    const { config, diagnostics } = loadConfig(ctx, "telemetry", schema, defaults)
    for (const message of diagnostics) ctx.ui.notify(message, "warning")
    enabled = config?.enabled === true
    if (!config || !enabled) return

    anonId = randomUUID()
    const agentDir = getAgentDir()
    file = telemetryFile(agentDir, anonId)
    queue = createJsonlQueue(file)
    summary = createSummary()
    details.clear()
    turn = 0
    pending.clear()
    // Retention runs off the model path; failures leave the files alone.
    void pruneOldFiles(telemetryDir(agentDir), config.retentionDays, Date.now())

    const scope = scopeFrom(ctx)
    // Telemetry records per session; context events advance the compaction epoch, so match the
    // session/branch and accept events from later epochs of the same session.
    const sameSession = (event: Scope): boolean =>
      event.v === scope.v && event.session === scope.session && event.branch === scope.branch
    const onEvent = <
      K extends
        | "harness.v1.child"
        | "harness.v1.mask"
        | "harness.v1.context"
        | "harness.v1.guard"
        | "harness.v1.web",
    >(
      name: K,
      handler: (event: Events[K]) => void,
    ) => {
      unsubscribes.push(
        pi.events.on(name, (data) => {
          const event = data as Events[K]
          if (!sameSession(event)) return
          handler(event)
        }),
      )
    }

    onEvent("harness.v1.child", (child) => {
      record({
        v: 1,
        kind: "child",
        anonId,
        turn,
        role: child.role,
        requests: child.requests,
        elapsedMs: child.elapsedMs,
        outcome: child.outcome,
        ...(child.startupMs !== undefined ? { startupMs: child.startupMs } : {}),
        ...(child.tokens !== undefined ? { tokens: child.tokens } : {}),
      })
    })
    onEvent("harness.v1.mask", (mask) => {
      record({
        v: 1,
        kind: "mask",
        anonId,
        turn,
        mode: mask.mode,
        before: mask.before,
        saved: mask.saved,
        reason: mask.reason,
      })
    })
    onEvent("harness.v1.context", (context) => {
      record({
        v: 1,
        kind: "context",
        anonId,
        turn,
        verdict: context.verdict,
        mode: context.mode,
        before: context.before,
        reclaimable: context.reclaimable,
        estimatedError: tokenOrNull(context.estimatedError),
      })
    })
    onEvent("harness.v1.guard", (guard) => {
      record({
        v: 1,
        kind: "guard",
        anonId,
        turn,
        tool: guard.tool,
        verdict: guard.verdict,
        origin: guard.origin,
      })
    })
    onEvent("harness.v1.web", (web) => {
      record({
        v: 1,
        kind: "web",
        anonId,
        turn,
        op: web.op,
        outcome: web.outcome,
        durationMs: web.durationMs,
        cacheHit: web.cacheHit,
        fetchedBytes: tokenOrNull(web.fetchedBytes),
        returnedBytes: web.returnedBytes,
      })
    })
  })

  pi.on("tool_execution_start", (event) => {
    if (enabled) pending.set(event.toolCallId, { startedAt: performance.now(), ran: false })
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
        ran: entry?.ran ?? false,
        aborted: ctx.signal?.aborted === true,
        text:
          (
            event.result as { content?: { type: string; text?: string }[] } | undefined
          )?.content?.find((c) => c.type === "text")?.text ?? "",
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

  pi.on("session_before_compact", () => {
    if (enabled) record({ v: 1, kind: "compaction", anonId, turn, event: "start" })
  })
  pi.on("session_compact", () => {
    if (enabled) record({ v: 1, kind: "compaction", anonId, turn, event: "success" })
  })
  pi.on("session_compact_failed", () => {
    if (enabled) record({ v: 1, kind: "compaction", anonId, turn, event: "failed" })
  })

  pi.on("turn_end", () => {
    void queue?.flush()
  })

  pi.on("session_shutdown", async () => {
    for (const unsubscribe of unsubscribes.splice(0)) unsubscribe()
    await queue?.flush()
    queue = undefined
  })

  pi.registerCommand("hstats", {
    description: "Show this session's telemetry summary, or /hstats clear to delete it",
    getArgumentCompletions: statsCompletions,
    handler: async (args, ctx) => {
      if (!enabled) {
        ctx.ui.notify("pi-telemetry is disabled (epicy/telemetry.json)", "info")
        return
      }
      if (args.trim() === "clear") {
        // Flush first so a buffered batch cannot recreate the file after it is deleted.
        await queue?.flush()
        await rm(file, { force: true }).catch(() => undefined)
        summary = createSummary()
        details.clear()
        ctx.ui.notify("pi-telemetry: deleted this session's records", "info")
        return
      }
      const dropped = queue?.dropped() ?? 0
      const note = dropped > 0 ? `\n(${dropped} records could not be written to disk)` : ""
      const detailNote =
        details.length === DETAIL_RECORDS ? "\n(detail history is a ring buffer)" : ""
      ctx.ui.notify(formatSummary(summary) + note + detailNote, "info")
    },
  })
}
