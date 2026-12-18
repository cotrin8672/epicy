import { readFileSync } from "node:fs"
import { isAbsolute, join, relative } from "node:path"
import {
  type ExtensionAPI,
  getAgentDir,
  loadProjectContextFiles,
} from "@earendil-works/pi-coding-agent"
import { loadConfig } from "@internal/config"
import { type Events, scopeFrom } from "@internal/contracts"
import pLimit, { type LimitFunction } from "p-limit"
import { type Static, Type } from "typebox"
import { type AgentRunResult, runAgentChild } from "./adapters/agent.ts"
import { guardAllowsTool, type GuardPolicy, resolvePersona } from "./domain/personas.ts"
import {
  buildSystemPrompt,
  EMPTY_TOKENS,
  isThinkingLevel,
  MAX_ANSWER_BYTES,
  MAX_SECONDS,
  MAX_TURNS,
  parseModelRef,
} from "./domain/run.ts"

const schema = Type.Object(
  {
    enabled: Type.Boolean(),
    parallel: Type.Integer({ minimum: 1, maximum: 4 }),
    // shortcut: only true; project AGENTS.md files are loaded for local personas. Add false when a
    // child must run without project instructions.
    inheritAgents: Type.Literal(true),
    personas: Type.Array(Type.String()),
    // Web tools web_searcher may use, checked by capability (search + fetch) rather than count.
    webTools: Type.Optional(Type.Array(Type.String())),
    maxTurns: Type.Integer({ minimum: 1 }),
    maxSeconds: Type.Number({ minimum: 1 }),
  },
  { additionalProperties: false },
)
type Config = Static<typeof schema>
const defaults: Config = {
  enabled: true,
  parallel: 2,
  inheritAgents: true,
  personas: ["explorer", "reviewer"],
  maxTurns: MAX_TURNS,
  maxSeconds: MAX_SECONDS,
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

export default function subagents(pi: ExtensionAPI) {
  let config: Config | undefined
  let limit: LimitFunction | undefined
  let registered = false
  let shutdown = new AbortController() // children must not outlive their session
  let agentsSeq = 0

  pi.on("session_start", (_event, ctx) => {
    const loaded = // User-level only: a project file cannot widen what a child may do or send (plan ch.02).
      loadConfig(ctx, "subagents", schema, defaults, { userOnly: true })
    for (const message of loaded.diagnostics) ctx.ui.notify(message, "warning")
    config = loaded.config?.enabled ? loaded.config : undefined
    limit = config && pLimit(config.parallel)
    shutdown.abort()
    shutdown = new AbortController()
    agentsSeq = 0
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
      const active = effectiveParentTools(pi.getActiveTools())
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
        "Run one read-only persona in-process with an isolated context and get its report: status, " +
        "summary, evidence, open questions. It sees only the task, not this conversation. explorer: local " +
        "code; reviewer: a change; web_searcher: comparing external sources (when both search and fetch " +
        "tools are available).",
      promptSnippet:
        "Delegate exploration, review or web research to a separate read-only subagent",
      parameters,
      async execute(_id, params, signal, _onUpdate, ctx) {
        if (!config || !limit) throw new Error("pi-subagents is disabled")
        const persona = resolvePersona(
          params.agent,
          config,
          effectiveParentTools(pi.getActiveTools()),
        )
        if (!persona.ok) throw new Error(`spawn_subagent ${params.agent}: ${persona.reason}`)

        const current = ctx.model
        if (!current) throw new Error("spawn_subagent: no model is selected in this session")
        // A child may only use the parent's provider connection (plan ch.11: 許可された接続先).
        const parsed = parseModelRef(params.model, current.provider)
        if (typeof parsed === "string") throw new Error(`spawn_subagent: ${parsed}`)
        const model =
          parsed === undefined
            ? current
            : (ctx.modelRegistry.find(parsed.provider, parsed.id) ??
              (() => {
                throw new Error(`spawn_subagent: model ${params.model} is not available`)
              })())
        const requestedThinking = params.thinking ?? ctx.thinkingLevel ?? "off"
        if (!isThinkingLevel(requestedThinking))
          throw new Error(`spawn_subagent: unknown thinking level "${requestedThinking}"`)

        const agentDir = getAgentDir()
        const projectFiles = ctx.isProjectTrusted()
          ? loadProjectContextFiles({ cwd: ctx.cwd, agentDir })
          : loadProjectContextFiles({ cwd: ctx.cwd, agentDir }).filter((file) => {
              const rel = relative(agentDir, file.path)
              return (
                rel !== "" &&
                !isAbsolute(rel) &&
                !rel.startsWith("..") &&
                !rel.includes("..\\") &&
                !rel.includes("../")
              )
            })
        const instructions = buildSystemPrompt(
          persona.instructions,
          persona.web ? [] : projectFiles,
          config.inheritAgents,
        )
        const stop = signal ? AbortSignal.any([signal, shutdown.signal]) : shutdown.signal
        const emitAgents = () => {
          if (!limit || !config) return
          pi.events.emit("harness.v1.agents", {
            ...scopeFrom(ctx),
            seq: ++agentsSeq,
            running: limit.activeCount,
            queued: limit.pendingCount,
            max: config.parallel,
          } satisfies Events["harness.v1.agents"])
        }

        emitAgents()
        const pending = limit(async (): Promise<AgentRunResult | undefined> => {
          emitAgents()
          if (stop.aborted) return undefined
          const startedAt = Date.now()
          try {
            const result = await runAgentChild({
              ctx,
              model,
              thinkingLevel: requestedThinking,
              toolNames: persona.tools,
              systemPrompt: instructions,
              task: params.task,
              parentStop: stop,
              maxTurns: config!.maxTurns,
              maxSeconds: config!.maxSeconds,
            })
            return { ...result, elapsedMs: Date.now() - startedAt }
          } finally {
            emitAgents()
          }
        })
        emitAgents()
        const run = await pending
        emitAgents()

        const outcome = run?.outcome ?? "cancelled"
        const requests = run?.requests ?? 0
        const elapsedMs = run?.elapsedMs ?? 0
        const tokens = run?.tokens ?? EMPTY_TOKENS
        const startupMs = run?.startupMs ?? undefined
        const text = run?.text ?? ""

        const event: Events["harness.v1.child"] = {
          ...scopeFrom(ctx),
          role: params.agent,
          requests,
          elapsedMs,
          outcome,
          ...(startupMs !== undefined ? { startupMs } : {}),
          tokens,
        }
        pi.events.emit("harness.v1.child", event)
        const answer = text.trim() ? truncateAnswer(text) : "(no answer)"
        const header = `${params.agent}: ${outcome} (${requests} requests, ${elapsedMs} ms)`
        return {
          content: [{ type: "text", text: `${header}\n\n${answer}` }],
          details: {
            outcome,
            requests,
            elapsedMs,
            model: `${model.provider}/${model.id}`,
            startupMs: startupMs ?? null,
            tokens,
          },
        }
      },
    })
  }
}

function truncateAnswer(text: string): string {
  const bytes = Buffer.from(text, "utf8")
  if (bytes.length <= MAX_ANSWER_BYTES) return text
  const marker = "\n[truncated]"
  const room = Math.max(0, MAX_ANSWER_BYTES - Buffer.byteLength(marker))
  const cut = bytes
    .subarray(0, room)
    .toString("utf8")
    .replace(/\uFFFD+$/, "")
  return `${cut}${marker}`
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : []
}

/** Read Guard's user-level policy so personas never advertise tools it would deny. */
function readGuardPolicy(): GuardPolicy | undefined {
  let raw: string
  try {
    raw = readFileSync(join(getAgentDir(), "harness.json"), "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
    return { denyAll: true }
  }
  let root: unknown
  try {
    root = JSON.parse(raw)
  } catch {
    return { denyAll: true }
  }
  if (typeof root !== "object" || root === null || Array.isArray(root)) return { denyAll: true }
  const plugins = (root as { plugins?: unknown }).plugins
  if (typeof plugins !== "object" || plugins === null || Array.isArray(plugins)) return undefined
  const guard = (plugins as { guard?: unknown }).guard
  if (guard === undefined) return undefined
  if (typeof guard !== "object" || guard === null || Array.isArray(guard)) return { denyAll: true }
  const section = guard as Record<string, unknown>
  if (section.enabled === false) return undefined
  const mode = section.mode === undefined ? "trusted" : section.mode
  if (mode !== "trusted" && mode !== "restricted") return { denyAll: true }
  const web =
    typeof section.web === "object" && section.web !== null && !Array.isArray(section.web)
      ? (section.web as Record<string, unknown>)
      : {}
  return {
    mode,
    allowTools: stringArray(section.allowTools),
    searchHosts: stringArray(web.searchHosts),
    fetchHosts: stringArray(web.fetchHosts),
  }
}

function effectiveParentTools(parentTools: readonly string[]): string[] {
  const policy = readGuardPolicy()
  return parentTools.filter((tool) => guardAllowsTool(tool, policy))
}
