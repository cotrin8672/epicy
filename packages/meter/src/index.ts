import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent"
import { loadConfig } from "@internal/config"
import { type Events, sameScope, type Scope, scopeFrom } from "@internal/contracts"
import { type Static, Type } from "typebox"
import { formatMeter, shouldAppend } from "./domain/meter.ts"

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
  let requestStartedAt = Date.now()
  let turn = 0
  const appended = new Set<string>() // messageEntryIds that already got a meter
  let unsubscribe: (() => void) | undefined

  pi.on("session_shutdown", () => unsubscribe?.())

  pi.on("session_start", (_event, ctx) => {
    unsubscribe = pi.events.on("harness.v1.jobs", (data) => {
      const event = data as Events["harness.v1.jobs"]
      if (!scope || !sameScope(event, scope)) return
      if (jobs && event.seq <= jobs.seq) return // stale or duplicate
      jobs = event
    })
    const result = loadConfig(ctx, "meter", schema, defaults)
    for (const message of result.diagnostics) ctx.ui.notify(message, "warning")
    config = result.config
    delivery = config?.enabled ? config.delivery : "off"
    scope = scopeFrom(ctx)
    jobs = undefined
    appended.clear()
    if (config?.showJobs) {
      const query: Events["harness.v1.jobs.query"] = { ...scopeFrom(ctx), requestId: scope.eventId }
      pi.events.emit("harness.v1.jobs.query", query)
    }
  })

  pi.on("before_agent_start", () => {
    requestStartedAt = Date.now()
    turn = 0
  })

  pi.on("turn_end", (event, ctx) => {
    turn++
    if (delivery === "off") return
    const text = render(ctx)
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

  function render(ctx: ExtensionContext): string {
    const usage = ctx.getContextUsage()
    return formatMeter({
      tokens: usage?.tokens,
      contextWindow: usage?.contextWindow,
      turn,
      elapsedMs: Date.now() - requestStartedAt,
      jobs: config?.showJobs ? jobs?.running : undefined,
    })
  }
}
