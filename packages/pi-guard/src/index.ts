import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { loadConfig } from "@internal/config"
import { type Static, Type } from "typebox"
import { decide } from "./domain/decide.ts"
import { createNodePaths } from "./node-paths.ts"

const schema = Type.Object(
  {
    enabled: Type.Boolean(),
    mode: Type.Union([Type.Literal("trusted"), Type.Literal("restricted")]),
    nonInteractive: Type.Literal("denyOnAsk"),
    roots: Type.Optional(Type.Array(Type.String())),
    allowTools: Type.Optional(Type.Array(Type.String())),
  },
  { additionalProperties: false },
)
type Config = Static<typeof schema>
const defaults: Config = { enabled: true, mode: "trusted", nonInteractive: "denyOnAsk" }

export default function guard(pi: ExtensionAPI) {
  const paths = createNodePaths()
  let config: Config | undefined

  pi.on("session_start", (_event, ctx) => {
    const loaded = loadConfig(ctx, "guard", schema, defaults)
    for (const message of loaded.diagnostics) ctx.ui.notify(message, "warning")
    config = loaded.config?.enabled ? loaded.config : undefined
  })

  // `tool_call` also fires for calls made by other tools (parentToolCallId), so nested calls pass
  // the same gate and cannot widen what this session allows.
  pi.on("tool_call", async (event, ctx) => {
    if (!config) return
    const decision = decide({
      tool: event.toolName,
      input: event.input,
      mode: config.mode,
      cwd: ctx.cwd,
      roots: [ctx.cwd, ...(config.roots ?? [])],
      readOnlyHint:
        pi.getAllTools().find((t) => t.name === event.toolName)?.annotations?.readOnlyHint === true,
      allowTools: config.allowTools ?? [],
      paths,
    })
    if (decision.verdict === "allow") return
    if (decision.verdict === "deny") return { block: true, reason: `pi-guard: ${decision.reason}` }
    // nonInteractive "denyOnAsk": without a UI to confirm, an ask is a deny.
    if (!ctx.hasUI)
      return { block: true, reason: `pi-guard: ${decision.reason} (no UI to confirm)` }
    // Approval covers this one execution only; it is never stored or reused.
    if (await ctx.ui.confirm(`Allow ${event.toolName}?`, decision.reason)) return
    return { block: true, reason: `pi-guard: denied by user (${decision.reason})` }
  })

  pi.registerCommand("hguard", {
    description: "Show pi-guard mode, roots and allowed tools",
    handler: async (_args, ctx) => {
      if (!config) {
        ctx.ui.notify("pi-guard is disabled (plugins.guard)", "info")
        return
      }
      const lines = [
        `mode: ${config.mode}`,
        `nonInteractive: ${config.nonInteractive}`,
        `roots: ${[ctx.cwd, ...(config.roots ?? [])].join(", ")}`,
        `allowTools: ${config.allowTools?.join(", ") || "(none)"}`,
      ]
      ctx.ui.notify(lines.join("\n"), "info")
    },
  })
}
