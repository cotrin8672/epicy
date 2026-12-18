import { tmpdir } from "node:os"
import { type ExtensionAPI, truncateHead } from "@earendil-works/pi-coding-agent"
import { loadConfig } from "@internal/config"
import { type Events, scopeFrom } from "@internal/contracts"
import pLimit, { type LimitFunction } from "p-limit"
import { type Static, Type } from "typebox"
import { type RunChild, runChildProcess } from "./adapters/child.ts"
import { buildChildArgs, childStatus, parseChildOutput, SUBAGENT_ENV } from "./domain/child.ts"
import { resolvePersona } from "./domain/personas.ts"

const schema = Type.Object(
  {
    enabled: Type.Boolean(),
    parallel: Type.Integer({ minimum: 1, maximum: 4 }),
    // shortcut: only true; Pi itself loads AGENTS.md from the child's cwd. Add false when a child
    // must run without project instructions.
    inheritAgents: Type.Literal(true),
    personas: Type.Array(Type.String()),
    // The web search and page fetch tools web_searcher may use, e.g. ["web_search", "web_fetch"].
    webTools: Type.Optional(Type.Array(Type.String(), { minItems: 2 })),
  },
  { additionalProperties: false },
)
type Config = Static<typeof schema>
const defaults: Config = {
  enabled: true,
  parallel: 2,
  inheritAgents: true,
  personas: ["explorer", "reviewer"],
}

const parameters = Type.Object({
  agent: Type.String({ description: "Persona: explorer, reviewer or web_searcher" }),
  task: Type.String({ description: "What the subagent must find out and report back" }),
  model: Type.Optional(
    Type.String({ description: "provider/id for the child (default: this session's model)" }),
  ),
  thinking: Type.Optional(
    Type.String({ description: "Thinking level for the child, e.g. low, high" }),
  ),
})

/** A child's answer is cut to 16 KiB, so one subagent cannot flood the parent's context. */
const MAX_ANSWER_BYTES = 16 * 1024

/** `runChild` is replaceable so contract tests never start a real child. */
export function createSubagents({ runChild = runChildProcess }: { runChild?: RunChild } = {}) {
  return function subagents(pi: ExtensionAPI) {
    // Inside a child pi this extension does nothing, so a subagent can never spawn another.
    if (process.env[SUBAGENT_ENV]) return

    let config: Config | undefined
    let limit: LimitFunction | undefined
    let registered = false
    let shutdown = new AbortController() // children must not outlive their session

    pi.on("session_start", (_event, ctx) => {
      const loaded = // User-level only: a project file cannot widen what a child may do or send (plan ch.02).
        loadConfig(ctx, "subagents", schema, defaults, { userOnly: true })
      for (const message of loaded.diagnostics) ctx.ui.notify(message, "warning")
      config = loaded.config?.enabled ? loaded.config : undefined
      limit = config && pLimit(config.parallel)
      shutdown = new AbortController()
      // shortcut: registered once per runtime; a changed description needs /reload.
      if (config && !registered) {
        registered = true
        register()
      }
    })
    pi.on("session_shutdown", () => shutdown.abort())

    pi.registerCommand("hagents", {
      description: "Show subagent personas, the parallel limit and the queue",
      handler: async (_args, ctx) => {
        if (!config || !limit)
          return ctx.ui.notify("pi-subagents is disabled (plugins.subagents)", "info")
        const active = pi.getActiveTools()
        const lines = config.personas.map((name) => {
          const p = resolvePersona(name, config!, active)
          return p.ok ? `${name}: ${p.tools.join(", ")}` : `${name}: unavailable (${p.reason})`
        })
        lines.push(
          `parallel ${config.parallel}: running ${limit.activeCount}, queued ${limit.pendingCount}`,
        )
        ctx.ui.notify(lines.join("\n"), "info")
      },
    })

    function register() {
      pi.registerTool({
        name: "spawn_subagent",
        label: "spawn_subagent",
        description:
          "Run one read-only persona in a separate Pi session and get its report: status, summary, evidence, " +
          "open questions. It sees only the task, not this conversation. explorer: local code; reviewer: a change; " +
          "web_searcher: comparing external sources (when enabled).",
        promptSnippet:
          "Delegate exploration, review or web research to a separate read-only subagent",
        parameters,
        async execute(_id, params, signal, _onUpdate, ctx) {
          if (!config || !limit) throw new Error("pi-subagents is disabled")
          const persona = resolvePersona(params.agent, config, pi.getActiveTools())
          if (!persona.ok) throw new Error(`spawn_subagent ${params.agent}: ${persona.reason}`)

          // A child may only use the parent's provider connection (plan ch.11: 許可された接続先).
          if (params.model && ctx.model && !params.model.startsWith(`${ctx.model.provider}/`))
            throw new Error(
              `spawn_subagent: model must use the current provider (${ctx.model.provider}/...)`,
            )
          const model =
            params.model ?? (ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined)
          const args = buildChildArgs({
            // shortcut: the child reruns this process's entry script, which is the pi CLI when Pi was
            // started from it. Hosts that embed Pi differently need a configurable pi command.
            entry: process.argv[1] ?? "pi",
            tools: persona.tools,
            instructions: persona.instructions,
            // Web research must not see project files or instructions (plan ch.11).
            noContextFiles: persona.web,
            model,
            thinking: params.thinking ?? ctx.thinkingLevel,
          })
          const stop = signal ? AbortSignal.any([signal, shutdown.signal]) : shutdown.signal
          const startedAt = Date.now()
          // A queued call whose parent stopped meanwhile never starts its child.
          const run = await limit(() =>
            stop.aborted
              ? undefined
              : runChild(args, {
                  cwd: persona.web ? tmpdir() : ctx.cwd,
                  env: { ...process.env, [SUBAGENT_ENV]: "1" },
                  input: params.task,
                  signal: stop,
                }),
          )
          const elapsedMs = Date.now() - startedAt
          const output = parseChildOutput(run?.stdout ?? "")
          const outcome = childStatus(output, {
            exitCode: run?.exitCode ?? 1,
            cancelled: !run || stop.aborted,
          })

          const event: Events["harness.v1.child"] = {
            ...scopeFrom(ctx),
            role: params.agent,
            requests: output.requests,
            elapsedMs,
            outcome,
          }
          pi.events.emit("harness.v1.child", event)
          const answer = output.text.trim() ? truncateAnswer(output.text) : "(no answer)"
          const header = `${params.agent}: ${outcome} (${output.requests} requests, ${elapsedMs} ms)`
          return {
            content: [{ type: "text", text: `${header}\n\n${answer}` }],
            details: { outcome, requests: output.requests, elapsedMs, model },
          }
        },
      })
    }
  }
}

function truncateAnswer(text: string): string {
  const cut = truncateHead(text, { maxBytes: MAX_ANSWER_BYTES })
  if (!cut.truncated) return text
  // truncateHead keeps whole lines only, so one huge line would come back empty.
  return `${cut.content || text.slice(0, MAX_ANSWER_BYTES)}\n[truncated]`
}

export default createSubagents()
