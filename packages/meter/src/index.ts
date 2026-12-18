import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent"
import { loadConfig } from "@internal/config"
import { type Events, sameScope, type Scope, scopeFrom } from "@internal/contracts"
import { type Static, Type } from "typebox"
import {
  formatMeter,
  growthP75,
  meterCompletions,
  nearCompaction,
  shouldAppend,
} from "./domain/meter.ts"

const CUSTOM_TYPE = "harness.meter.v1"
const Delivery = Type.Union([Type.Literal("model"), Type.Literal("tui"), Type.Literal("off")])
const schema = Type.Object(
  { enabled: Type.Boolean(), delivery: Delivery, showJobs: Type.Boolean() },
  { additionalProperties: false },
)
type Config = Static<typeof schema>
const defaults: Config = { enabled: true, delivery: "model", showJobs: true }

export default function meter(pi: ExtensionAPI) {
  let config: Config | undefined
  let delivery: Config["delivery"] = "off"
  let scope: Scope | undefined
  let jobs: Events["harness.v1.jobs"] | undefined
  let agents: Events["harness.v1.agents"] | undefined
  let requestStartedAt = Date.now()
  let turn = 0
  let previousTokens: number | null = null
  let growth: number[] = []
  let liveCtx: ExtensionContext | undefined
  let lastUsed: number | null = null
  let lastWindow: number | undefined
  let peakAgents: { running: number; max: number } | undefined
  const appended = new Set<string>() // messageEntryIds that already got a meter
  let unsubscribes: (() => void)[] = []

  const resetGrowth = () => {
    previousTokens = null
    growth = []
  }

  pi.on("session_shutdown", () => {
    for (const unsubscribe of unsubscribes.splice(0)) unsubscribe()
  })

  pi.on("session_start", (_event, ctx) => {
    for (const unsubscribe of unsubscribes.splice(0)) unsubscribe()
    unsubscribes = [
      pi.events.on("harness.v1.jobs", (data) => {
        const event = data as Events["harness.v1.jobs"]
        if (!scope || !sameScope(event, scope)) return
        if (jobs && event.seq <= jobs.seq) return // stale or duplicate
        jobs = event
      }),
      pi.events.on("harness.v1.agents", (data) => {
        const event = data as Events["harness.v1.agents"]
        if (!scope || !sameScope(event, scope)) return
        if (agents && event.seq <= agents.seq) return
        agents = event
        if (event.running > 0)
          peakAgents = {
            running: Math.max(peakAgents?.running ?? 0, event.running),
            max: event.max,
          }
        if (delivery === "tui" && liveCtx)
          liveCtx.ui.setStatus(CUSTOM_TYPE, render(liveCtx, lastUsed, lastWindow))
      }),
    ]
    const result = loadConfig(ctx, "meter", schema, defaults)
    for (const message of result.diagnostics) ctx.ui.notify(message, "warning")
    config = result.config
    delivery = config?.enabled ? config.delivery : "off"
    scope = scopeFrom(ctx)
    liveCtx = ctx
    jobs = undefined
    agents = undefined
    peakAgents = undefined
    lastUsed = null
    lastWindow = undefined
    appended.clear()
    resetGrowth()
    if (config?.showJobs) {
      const query: Events["harness.v1.jobs.query"] = { ...scopeFrom(ctx), requestId: scope.eventId }
      pi.events.emit("harness.v1.jobs.query", query)
    }
  })

  pi.on("model_select", resetGrowth)
  pi.on("session_tree", resetGrowth)
  pi.on("session_compact", resetGrowth)

  pi.on("before_agent_start", () => {
    requestStartedAt = Date.now()
    turn = 0
    peakAgents = undefined
  })

  pi.on("turn_end", (event, ctx) => {
    turn++
    const usage = ctx.getContextUsage()
    const used = usage?.tokens ?? null
    if (used !== null && previousTokens !== null)
      growth = [...growth, used - previousTokens].slice(-8)
    previousTokens = used
    liveCtx = ctx
    lastUsed = used
    lastWindow = usage?.contextWindow
    if (delivery === "off") return
    const text = render(ctx, used, usage?.contextWindow)
    peakAgents = undefined
    if (delivery === "tui") {
      ctx.ui.setStatus(CUSTOM_TYPE, text)
      return
    }
    if (
      !shouldAppend(event.outcome, event.toolResults.length, appended.has(event.messageEntryId))
    ) {
      return
    }
    appended.add(event.messageEntryId)
    return {
      entries: [
        ...event.entries,
        { type: "custom_message", customType: CUSTOM_TYPE, content: text, display: false },
      ],
    }
  })

  pi.registerCommand("hmeter", {
    description: "Meter delivery for this session: model, tui or off",
    getArgumentCompletions: meterCompletions,
    handler: async (args, ctx) => {
      const mode = args.trim()
      if (mode !== "model" && mode !== "tui" && mode !== "off") {
        ctx.ui.notify(`Usage: /hmeter model|tui|off (now: ${delivery})`, "info")
        return
      }
      delivery = mode
      ctx.ui.setStatus(CUSTOM_TYPE, undefined)
    },
  })

  function render(
    ctx: ExtensionContext,
    used: number | null,
    contextWindow: number | undefined,
  ): string {
    const compaction = resolveCompaction(pi, ctx)
    const window = contextWindow ?? ctx.model?.contextWindow
    const turnsRemaining = nearCompaction({
      usedTokens: used,
      windowTokens: window,
      reserveTokens: compaction?.reserveTokens ?? 16_384,
      growth: growthP75(growth),
      compactionEnabled: compaction?.enabled !== false,
    })
    const agentsInfo =
      agents && (agents.running > 0 || agents.queued > 0)
        ? { running: agents.running, max: agents.max }
        : delivery === "model"
          ? peakAgents
          : undefined
    return formatMeter({
      tokens: used,
      contextWindow: window,
      turn,
      elapsedMs: Date.now() - requestStartedAt,
      jobs: config?.showJobs ? jobs?.running : undefined,
      agents: agentsInfo,
      turnsRemaining,
    })
  }
}

type CompactionSettings = {
  enabled?: boolean | undefined
  reserveTokens?: number | undefined
}

/** Resolve Pi's compaction settings including per-model overrides (same as @epicy/context). */
function resolveCompaction(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
): CompactionSettings | undefined {
  const compaction = pi.getSettings().compaction as
    | (CompactionSettings & { modelOverrides?: Record<string, CompactionSettings | undefined> })
    | undefined
  const key = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined
  const override = key ? compaction?.modelOverrides?.[key] : undefined
  return override ? { ...compaction, ...override } : compaction
}
