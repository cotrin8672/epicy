import { isAbsolute, join, relative } from "node:path"
import {
  type ExtensionAPI,
  getAgentDir,
  loadProjectContextFiles,
} from "@earendil-works/pi-coding-agent"
import { loadConfig, readUserConfig } from "@internal/config"
import { type Events, scopeFrom } from "@internal/contracts"
import pLimit, { type LimitFunction } from "p-limit"
import { type Static, Type } from "typebox"
import { type AgentRunResult, runAgentChild } from "./adapters/agent.ts"
import { loadPersonaFiles } from "./adapters/persona-files.ts"
import {
  BUILT_IN_PERSONAS,
  guardAllowsTool,
  type GuardPolicy,
  type PersonaDef,
  resolvePersona,
} from "./domain/personas.ts"
import {
  buildSystemPrompt,
  EMPTY_TOKENS,
  isThinkingLevel,
  MAX_ANSWER_BYTES,
  MAX_SECONDS,
  MAX_TURNS,
  modelAllowed,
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
  personas: ["explorer", "reviewer", "web_searcher"],
  maxTurns: MAX_TURNS,
  maxSeconds: MAX_SECONDS,
}

const parameters = (personas: string) =>
  Type.Object({
    agent: Type.String({ description: `Persona: ${personas}` }),
    task: Type.String({ description: "What the subagent must find out and report back" }),
    model: Type.Optional(
      Type.String({
        description:
          "provider/id for the child (default: the persona's model, else this session's model)",
      }),
    ),
    thinking: Type.Optional(
      Type.String({ description: "Thinking level for the child, e.g. low, high" }),
    ),
  })

export default function subagents(pi: ExtensionAPI) {
  let config: Config | undefined
  let limit: LimitFunction | undefined
  let registeredFor = "" // the persona names the registered tool describes
  let custom: Record<string, PersonaDef> = {}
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
    const files = loadPersonaFiles({
      userDir: join(getAgentDir(), "epicy", "personas"),
      // A project can only add personas, and only when trusted; they cannot widen any tool.
      projectDir: ctx.isProjectTrusted() ? join(ctx.cwd, ".pi", "epicy", "personas") : undefined,
    })
    for (const message of files.diagnostics) ctx.ui.notify(message, "warning")
    custom = files.personas
    if (config) {
      // Children only get what the parent has active, and Pi starts with just read, bash, edit
      // and write. The read-only search tools cost little, so installing this plugin turns them on.
      const active = new Set(pi.getActiveTools())
      const available = new Set(pi.getAllTools().map((tool) => tool.name))
      const missing = ["grep", "find", "ls"].filter(
        (name) => available.has(name) && !active.has(name),
      )
      if (missing.length > 0) pi.setActiveTools([...active, ...missing])
      // The tool lists the personas the model can pick; register again when that list changed.
      const listing = personaListing()
      if (listing !== registeredFor) {
        registeredFor = listing
        register(listing)
      }
    }
  })
  pi.on("session_shutdown", () => shutdown.abort())

  pi.registerCommand("hagents", {
    description: "Show subagent personas, the parallel limit and the queue",
    handler: async (_args, ctx) => {
      if (!config || !limit)
        return ctx.ui.notify("pi-subagents is disabled (epicy/subagents.json)", "info")
      const active = effectiveParentTools(pi.getActiveTools())
      const lines = personaNames().map((name) => {
        const p = resolvePersona(name, config!, active, custom)
        const origin = custom[name] ? ` (${custom[name].origin} file)` : ""
        return p.ok
          ? `${name}${origin}: ${p.tools.join(", ")}${p.model ? ` [model ${p.model}]` : ""}`
          : `${name}${origin}: unavailable (${p.reason})`
      })
      lines.push(
        `parallel ${config.parallel}: running ${limit.activeCount}, queued ${limit.pendingCount}`,
      )
      ctx.ui.notify(lines.join("\n"), "info")
    },
  })

  /** Built-ins listed in the config, plus every persona file (a file is enabled by existing). */
  function personaNames(): string[] {
    return [...new Set([...(config?.personas ?? []), ...Object.keys(custom)])]
  }

  function personaListing(): string {
    return personaNames()
      .map((name) => {
        const def = custom[name] ?? BUILT_IN_PERSONAS[name]
        return def ? `${name} (${def.description})` : name
      })
      .join("; ")
  }

  function register(listing: string) {
    pi.registerTool({
      name: "spawn_subagent",
      label: "spawn_subagent",
      description:
        "Run one read-only persona in-process with an isolated context and get its report: status, " +
        "summary, evidence, open questions. It sees only the task, not this conversation. " +
        `Personas: ${listing}. web personas work only when search and fetch tools are available.`,
      promptSnippet:
        "Delegate exploration, review or web research to a separate read-only subagent",
      parameters: parameters(listing),
      async execute(_id, params, signal, _onUpdate, ctx) {
        if (!config || !limit) throw new Error("pi-subagents is disabled")
        const persona = resolvePersona(
          params.agent,
          config,
          effectiveParentTools(pi.getActiveTools()),
          custom,
        )
        if (!persona.ok) throw new Error(`spawn_subagent ${params.agent}: ${persona.reason}`)

        const current = ctx.model
        if (!current) throw new Error("spawn_subagent: no model is selected in this session")
        // Any model the user has credentials for may run a child: `model` of the call, else the
        // persona's own, else the parent's. A scoped model list (--models) is the allowlist.
        const parsed = parseModelRef(params.model ?? persona.model)
        if (typeof parsed === "string") throw new Error(`spawn_subagent: ${parsed}`)
        const model =
          parsed === undefined ? current : ctx.modelRegistry.find(parsed.provider, parsed.id)
        if (!model)
          throw new Error(
            `spawn_subagent: model ${parsed?.provider}/${parsed?.id} is not available`,
          )
        // No credentials check here: Pi resolves auth per request, and a missing login comes back
        // as the child's error text ("Provider is not configured: ...").
        if (
          !modelAllowed(
            model,
            ctx.scopedModels.map((scoped) => scoped.model),
            current,
          )
        )
          throw new Error(
            `spawn_subagent: model ${model.provider}/${model.id} is not in this session's scoped models`,
          )
        const requestedThinking = params.thinking ?? persona.thinking ?? ctx.thinkingLevel ?? "off"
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
        const reason = run?.errorMessage?.slice(0, 500)
        const answer = text.trim()
          ? truncateAnswer(text)
          : `(no answer)${reason ? `\nerror: ${reason}` : ""}`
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
            ...(reason ? { errorMessage: reason } : {}),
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
  let section: Record<string, unknown> | undefined
  try {
    section = readUserConfig("guard")
  } catch {
    return { denyAll: true }
  }
  if (section === undefined || section.enabled === false) return undefined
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
