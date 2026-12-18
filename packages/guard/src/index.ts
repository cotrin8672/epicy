import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { loadConfig } from "@internal/config"
import { type Events, scopeFrom } from "@internal/contracts"
import { type Static, Type } from "typebox"
import { type Decision, decide } from "./domain/decide.ts"
import { createNodePaths } from "./node-paths.ts"

const schema = Type.Object(
  {
    enabled: Type.Boolean(),
    mode: Type.Union([Type.Literal("trusted"), Type.Literal("restricted")]),
    nonInteractive: Type.Literal("denyOnAsk"),
    roots: Type.Optional(Type.Array(Type.String())),
    allowTools: Type.Optional(Type.Array(Type.String())),
    web: Type.Optional(
      Type.Object(
        {
          searchHosts: Type.Optional(Type.Array(Type.String())),
          fetchHosts: Type.Optional(Type.Array(Type.String())),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
)
type Config = Static<typeof schema>
const defaults: Config = { enabled: true, mode: "trusted", nonInteractive: "denyOnAsk" }

export default function guard(pi: ExtensionAPI) {
  const paths = createNodePaths()
  // "invalid" fails closed: a broken permission config must not silently turn the guard off (plan ch.02).
  let config: Config | "off" | "invalid" = "off"

  pi.on("session_start", (_event, ctx) => {
    // User-level only: a project's .pi/harness.json can never relax the guard.
    const loaded = loadConfig(ctx, "guard", schema, defaults, { userOnly: true })
    for (const message of loaded.diagnostics) ctx.ui.notify(message, "warning")
    config = !loaded.config ? "invalid" : loaded.config.enabled ? loaded.config : "off"
  })

  // `tool_call` also fires for calls made by other tools (parentToolCallId), so nested calls pass
  // the same gate and cannot widen what this session allows.
  pi.on("tool_call", async (event, ctx) => {
    if (config === "off") return
    if (config === "invalid") {
      pi.events.emit("harness.v1.guard", {
        ...scopeFrom(ctx),
        tool: event.toolName,
        verdict: "deny",
        origin: event.parentToolCallId ? "nested" : "direct",
      } satisfies Events["harness.v1.guard"])
      return {
        block: true,
        reason: "pi-guard: invalid plugins.guard configuration, every tool call is denied",
      }
    }
    let decision: Decision
    try {
      decision = decide({
        tool: event.toolName,
        input: event.input,
        mode: config.mode,
        cwd: ctx.cwd,
        roots: [ctx.cwd, ...(config.roots ?? [])],
        readOnlyHint:
          pi.getAllTools().find((t) => t.name === event.toolName)?.annotations?.readOnlyHint ===
          true,
        allowTools: config.allowTools ?? [],
        nested: event.parentToolCallId !== undefined,
        web: config.web,
        paths,
      })
    } catch {
      decision = { verdict: "deny", reason: "path could not be resolved" }
    }
    pi.events.emit("harness.v1.guard", {
      ...scopeFrom(ctx),
      tool: event.toolName,
      verdict: decision.verdict,
      origin: event.parentToolCallId ? "nested" : "direct",
    } satisfies Events["harness.v1.guard"])
    if (decision.verdict === "allow") return
    if (decision.verdict === "deny") return { block: true, reason: `pi-guard: ${decision.reason}` }
    // nonInteractive "denyOnAsk": without a UI to confirm, an ask is a deny.
    if (!ctx.hasUI)
      return { block: true, reason: `pi-guard: ${decision.reason} (no UI to confirm)` }
    // The dialog names the exact target for the user; the model only ever sees the reason.
    const input = event.input as Record<string, unknown>
    const target =
      [input.command, input.path, input.file_path, input.url, input.ref].find(
        (v) => typeof v === "string",
      ) ?? ""
    // Approval covers this one execution only; it is never stored or reused.
    if (await ctx.ui.confirm(`Allow ${event.toolName}? (${decision.reason})`, target)) return
    return { block: true, reason: `pi-guard: denied by user (${decision.reason})` }
  })

  pi.registerCommand("hguard", {
    description: "Show pi-guard mode, roots and allowed tools",
    handler: async (_args, ctx) => {
      if (typeof config === "string")
        return ctx.ui.notify(
          `pi-guard is ${config} (plugins.guard in ~/.pi/agent/harness.json)`,
          "info",
        )
      const lines = [
        `mode: ${config.mode}`,
        `nonInteractive: ${config.nonInteractive}`,
        `roots: ${[ctx.cwd, ...(config.roots ?? [])].join(", ")}`,
        `allowTools: ${config.allowTools?.join(", ") || "(none)"}`,
        `web searchHosts: ${config.web?.searchHosts?.join(", ") || "(none)"}`,
        `web fetchHosts: ${config.web?.fetchHosts?.join(", ") || "(none)"}`,
      ]
      ctx.ui.notify(lines.join("\n"), "info")
    },
  })
}
