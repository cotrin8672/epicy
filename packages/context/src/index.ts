import type { ExtensionAPI, SessionEntry } from "@earendil-works/pi-coding-agent"
import { loadConfig } from "@internal/config"
import { type Events, scopeFrom } from "@internal/contracts"
import { type Static, Type } from "typebox"
import { reclaimableTokens, growthP75, type ToolResultSample } from "./domain/budget.ts"
import { type Decision, decide } from "./domain/decide.ts"

const RECORD_TYPE = "harness.context.v1"

const schema = Type.Object(
  {
    enabled: Type.Boolean(),
    // shortcut: only "shadow" (decide and record); "apply" comes once trimming is proven safe (plan PR13).
    mode: Type.Literal("shadow"),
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

  // A compaction, model switch or branch move only looks like growth: start sampling again.
  const resetGrowth = () => {
    previousTokens = null
    growth = []
  }

  pi.on("session_start", (_event, ctx) => {
    const loaded = loadConfig(ctx, "context", schema, defaults)
    for (const message of loaded.diagnostics) ctx.ui.notify(message, "warning")
    config = loaded.config?.enabled ? loaded.config : undefined
    epoch = ctx.sessionManager.getBranch().filter((entry) => entry.type === "compaction").length
    compacting = false
    last = undefined
    resetGrowth()
  })
  pi.on("session_before_compact", () => {
    compacting = true
  })
  pi.on("session_compact", () => {
    compacting = false
    epoch++
    resetGrowth()
  })
  pi.on("session_compact_failed", () => {
    compacting = false // the epoch only advances on success
  })
  pi.on("model_select", resetGrowth)
  pi.on("session_tree", resetGrowth)

  pi.on("turn_end", (event, ctx) => {
    if (!config) return
    const used = ctx.getContextUsage()?.tokens ?? null
    if (used !== null && previousTokens !== null)
      growth = [...growth, used - previousTokens].slice(-config.lookback)
    previousTokens = used

    const compaction = pi.getSettings().compaction
    const keepRecentTokens = compaction?.keepRecentTokens ?? 20_000
    last = decide({
      windowTokens: ctx.model?.contextWindow,
      reserveTokens: compaction?.reserveTokens ?? 16_384,
      usedTokens: used,
      growth: growthP75(growth),
      reclaimable: reclaimableTokens(
        toolResultSamples(ctx.sessionManager.buildContextEntries()),
        keepRecentTokens,
      ),
      keepRecentTokens,
      leadTurns: config.leadTurns,
      minSavedTurns: config.minSavedTurns,
      compactionEnabled: compaction?.enabled !== false,
      compacting,
      appliedThisEpoch: 0, // shadow mode never trims, so no batch is ever applied
      maxBatchesPerEpoch: config.maxBatchesPerEpoch,
    })
    if (last.verdict === "candidate") {
      const event: Events["harness.v1.mask"] = {
        ...scopeFrom(ctx, epoch),
        mode: "shadow",
        before: used ?? 0,
        saved: last.reclaimable,
        reason: last.reason,
      }
      pi.events.emit("harness.v1.mask", event)
    }
    // A `custom` entry is stored in the session but never sent to the model.
    return {
      entries: [
        ...event.entries,
        { type: "custom", customType: RECORD_TYPE, data: { ...last, epoch } },
      ],
    }
  })

  pi.registerCommand("hcontext", {
    description: "Show the last pi-context decision and why",
    handler: async (_args, ctx) => {
      if (!config) return ctx.ui.notify("pi-context is disabled (plugins.context)", "info")
      if (!last) return ctx.ui.notify(`pi-context: shadow, epoch ${epoch}, no decision yet`, "info")
      const numbers = `limit ${last.limit}, headroom ${last.headroom}, trigger ${last.trigger}, growth ${last.growth}, reclaimable ${last.reclaimable}, needed ${last.needed}`
      ctx.ui.notify(
        `pi-context: shadow, epoch ${epoch}: ${last.verdict} — ${last.reason}\n${numbers}`,
        "info",
      )
    },
  })
}

/** Text size and age in turns of every tool result still in the model's context (compaction applied). */
function toolResultSamples(branch: readonly SessionEntry[]): ToolResultSample[] {
  const samples: ToolResultSample[] = []
  let age = 0
  for (const entry of [...branch].reverse()) {
    if (entry.type !== "message") continue
    if (entry.message.role === "assistant") age++
    if (entry.message.role !== "toolResult") continue
    const chars = entry.message.content.reduce(
      (sum, block) => sum + (block.type === "text" ? block.text.length : 0),
      0,
    )
    samples.push({ chars, age })
  }
  return samples
}
