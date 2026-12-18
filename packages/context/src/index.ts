import {
  estimateTokens,
  type ExtensionAPI,
  type SessionBoundaryDraft,
  type SessionEntry,
} from "@earendil-works/pi-coding-agent"
import { loadConfig } from "@internal/config"
import { type Events, scopeFrom } from "@internal/contracts"
import { type Static, Type } from "typebox"
import { growthP75, planMasks, selectTargets, type ToolResultSample } from "./domain/budget.ts"
import { type Decision, decide } from "./domain/decide.ts"
import { classifyResults, type ToolResultMeta } from "./domain/protect.ts"

const RECORD_TYPE = "harness.context.v1"

const schema = Type.Object(
  {
    enabled: Type.Boolean(),
    mode: Type.Union([Type.Literal("shadow"), Type.Literal("apply")]),
    lookback: Type.Integer({ minimum: 1 }),
    leadTurns: Type.Integer({ minimum: 0 }),
    minSavedTurns: Type.Number({ minimum: 0 }),
    maxBatchesPerEpoch: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
)
type Config = Static<typeof schema>
const defaults: Config = {
  enabled: true,
  mode: "shadow",
  lookback: 8,
  leadTurns: 3,
  minSavedTurns: 2,
  maxBatchesPerEpoch: 1,
}

export default function context(pi: ExtensionAPI) {
  let config: Config | undefined
  let epoch = 0
  let compacting = false
  let previousTokens: number | null = null
  let growth: number[] = []
  let last: Decision | undefined
  let lastEstimatedError: number | null = null
  let appliedThisEpoch = 0
  let maskedIds = new Set<string>()

  // A compaction, model switch or branch move only looks like growth: start sampling again.
  const resetGrowth = () => {
    previousTokens = null
    growth = []
  }

  const syncFromBranch = (ctx: {
    sessionManager: {
      getBranch: () => SessionEntry[]
      buildContextEntries: () => SessionEntry[]
    }
  }) => {
    const branch = ctx.sessionManager.getBranch()
    epoch = branch.filter((entry) => entry.type === "compaction").length
    const lastCompaction = branch.findLastIndex((entry) => entry.type === "compaction")
    const tail = branch.slice(lastCompaction + 1)
    appliedThisEpoch = tail.filter((entry) => {
      if (entry.type !== "custom" || entry.customType !== RECORD_TYPE) return false
      const data = entry.data as { mode?: unknown; saved?: unknown } | undefined
      return data?.mode === "apply" && typeof data.saved === "number" && data.saved > 0
    }).length
    maskedIds = new Set(
      ctx.sessionManager
        .buildContextEntries()
        .flatMap((entry) => (entry.type === "context_edit" ? [entry.targetId] : [])),
    )
  }

  pi.on("session_start", (_event, ctx) => {
    const loaded = loadConfig(ctx, "context", schema, defaults)
    for (const message of loaded.diagnostics) ctx.ui.notify(message, "warning")
    config = loaded.config?.enabled ? loaded.config : undefined
    syncFromBranch(ctx)
    compacting = false
    last = undefined
    lastEstimatedError = null
    resetGrowth()
  })
  pi.on("session_before_compact", () => {
    compacting = true
  })
  pi.on("session_compact", (_event, ctx) => {
    compacting = false
    syncFromBranch(ctx)
    resetGrowth()
  })
  pi.on("session_compact_failed", () => {
    compacting = false // the epoch only advances on success, and a failed batch is not retried
  })
  pi.on("model_select", resetGrowth)
  pi.on("session_tree", (_event, ctx) => {
    syncFromBranch(ctx)
    resetGrowth()
  })

  pi.on("turn_end", (event, ctx) => {
    if (!config) return
    // Error and aborted turns must not poison growth samples or consume an apply batch.
    if (event.outcome !== "completed") {
      resetGrowth()
      return
    }
    const mode = config.mode
    const used = ctx.getContextUsage()?.tokens ?? null
    if (used !== null && previousTokens !== null)
      growth = [...growth, used - previousTokens].slice(-config.lookback)
    previousTokens = used

    const compaction = resolveCompaction(pi, ctx)
    const keepRecentTokens = compaction?.keepRecentTokens ?? 20_000
    const entries = ctx.sessionManager.buildContextEntries()
    const projection = ctx.sessionManager.buildSessionProjection()
    const estimated = projection.messages.reduce((sum, message) => sum + estimateTokens(message), 0)
    const estimatedError = used !== null ? Math.abs(estimated - used) : null
    lastEstimatedError = estimatedError
    const projectedById = new Map(
      projection.entries.map((entry) => [entry.sourceEntry.id, entry.messages]),
    )
    const samples = toolResultSamples(entries, projectedById, maskedIds)
    const plan = planMasks(samples, keepRecentTokens)

    last = decide({
      windowTokens: ctx.model?.contextWindow,
      reserveTokens: compaction?.reserveTokens ?? 16_384,
      usedTokens: used,
      growth: growthP75(growth),
      reclaimable: plan.saved,
      keepRecentTokens,
      leadTurns: config.leadTurns,
      minSavedTurns: config.minSavedTurns,
      compactionEnabled: compaction?.enabled !== false,
      compacting,
      appliedThisEpoch: mode === "apply" ? appliedThisEpoch : 0,
      maxBatchesPerEpoch: config.maxBatchesPerEpoch,
    })

    const extraEntries: SessionBoundaryDraft[] = []
    let saved = 0
    if (last.verdict === "candidate") {
      if (mode === "apply") {
        const targets = plan.targets.filter((target) => !maskedIds.has(target.id))
        const selected = selectTargets(targets, last.needed ?? 0)
        if (selected.targets.length > 0) {
          // shortcut: context_edit replaces message content only; tool details stay in raw session
          // data and are not model-facing content. Upgrade if Pi's context_edit covers details.
          for (const target of selected.targets) {
            maskedIds.add(target.id)
            extraEntries.push({
              type: "context_edit",
              targetId: target.id,
              replacement: { content: [{ type: "text", text: target.stubText }] },
            })
          }
          saved = selected.saved
          appliedThisEpoch++
        }
      } else {
        saved = plan.saved
      }
      if (saved > 0 || mode === "shadow") {
        const event: Events["harness.v1.mask"] = {
          ...scopeFrom(ctx, epoch),
          mode,
          before: used ?? 0,
          saved,
          reason: last.reason,
        }
        pi.events.emit("harness.v1.mask", event)
      }
    }
    pi.events.emit("harness.v1.context", {
      ...scopeFrom(ctx, epoch),
      verdict: last.verdict,
      mode,
      before: used ?? 0,
      reclaimable: last.reclaimable,
      estimatedError,
    } satisfies Events["harness.v1.context"])

    // A `custom` entry is stored in the session but never sent to the model.
    return {
      entries: [
        ...event.entries,
        ...extraEntries,
        {
          type: "custom",
          customType: RECORD_TYPE,
          data: { ...last, mode, epoch, saved, estimatedError },
        },
      ],
    }
  })

  pi.registerCommand("hcontext", {
    description: "Show the last pi-context decision and why",
    handler: async (_args, ctx) => {
      if (!config) return ctx.ui.notify("pi-context is disabled (epicy/context.json)", "info")
      if (!last)
        return ctx.ui.notify(`pi-context: ${config.mode}, epoch ${epoch}, no decision yet`, "info")
      const numbers =
        `limit ${last.limit}, headroom ${last.headroom}, trigger ${last.trigger}, growth ${last.growth}, ` +
        `reclaimable ${last.reclaimable}, needed ${last.needed}` +
        (lastEstimatedError !== null ? `, estimate error ${lastEstimatedError}` : "")
      ctx.ui.notify(
        `pi-context: ${config.mode}, epoch ${epoch} (applied ${appliedThisEpoch}): ${last.verdict} — ${last.reason}\n${numbers}`,
        "info",
      )
    },
  })
}

type CompactionSettings = {
  enabled?: boolean | undefined
  reserveTokens?: number | undefined
  keepRecentTokens?: number | undefined
}

/** Resolve Pi's compaction settings including per-model overrides (plan 5.2). */
function resolveCompaction(
  pi: ExtensionAPI,
  ctx: { model?: { provider: string; id: string } | undefined },
): CompactionSettings | undefined {
  const compaction = pi.getSettings().compaction as
    | (CompactionSettings & {
        modelOverrides?: Record<string, CompactionSettings | undefined>
      })
    | undefined
  if (!compaction || !ctx.model) return compaction
  const key = `${ctx.model.provider}/${ctx.model.id}`
  const override = compaction.modelOverrides?.[key]
  return override ? { ...compaction, ...override } : compaction
}

/** Classify and measure every tool result still in the model's context (after context edits). */
function toolResultSamples(
  entries: readonly SessionEntry[],
  projectedById: ReadonlyMap<string, readonly Parameters<typeof estimateTokens>[0][]>,
  maskedIds: ReadonlySet<string>,
): ToolResultSample[] {
  const callArgs = new Map<string, Record<string, unknown>>()
  for (const entry of entries) {
    if (entry.type !== "message" || entry.message.role !== "assistant") continue
    if (!Array.isArray(entry.message.content)) continue
    for (const block of entry.message.content) {
      if (block.type === "toolCall" && block.id && typeof block.id === "string") {
        callArgs.set(block.id, (block.arguments ?? {}) as Record<string, unknown>)
      }
    }
  }
  const metas: ToolResultMeta[] = []
  let age = 0
  for (const entry of [...entries].reverse()) {
    if (entry.type !== "message") continue
    if (entry.message.role === "assistant") age++
    if (entry.message.role !== "toolResult") continue
    const message = entry.message
    const projected = projectedById.get(entry.id)?.find((item) => item.role === "toolResult")
    const args = callArgs.get(message.toolCallId) ?? {}
    const path =
      typeof args.path === "string"
        ? args.path
        : typeof args.file_path === "string"
          ? args.file_path
          : undefined
    const command = typeof args.command === "string" ? args.command : undefined
    const content = projected && "content" in projected ? projected.content : message.content
    const text = Array.isArray(content)
      ? content.map((block) => (block.type === "text" ? block.text : "")).join("\n")
      : typeof content === "string"
        ? content
        : ""
    metas.push({
      id: entry.id,
      tool: message.toolName,
      age,
      tokens: estimateTokens(projected ?? message),
      text,
      hasError: message.isError === true,
      path,
      command,
      masked: maskedIds.has(entry.id),
    })
  }
  return classifyResults(metas).map((result) => ({
    id: result.id,
    tokens: result.tokens,
    age: result.age,
    protected: result.protected,
    duplicate: result.duplicate,
    stubText: result.stubText,
    stubTokens: estimateStubTokens(result.stubText),
  }))
}

/** Token count of the replacement stub, using Pi's own estimator on a tool-result message. */
function estimateStubTokens(text: string): number {
  return estimateTokens({
    role: "toolResult",
    toolCallId: "stub",
    toolName: "stub",
    content: [{ type: "text", text }],
    isError: false,
    timestamp: 0,
  } as Parameters<typeof estimateTokens>[0])
}
