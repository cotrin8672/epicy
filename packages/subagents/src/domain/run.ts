export type ChildOutcome = "completed" | "partial" | "cancelled" | "failed"

export type ChildTokens = {
  input: number | null
  output: number | null
  cacheRead: number | null
  cacheWrite: number | null
}

export const EMPTY_TOKENS: ChildTokens = {
  input: null,
  output: null,
  cacheRead: null,
  cacheWrite: null,
}

/** Budget defaults from plan v0.2: 20 turns, 180 seconds, 16 KiB final report. */
export const MAX_TURNS = 20
export const MAX_SECONDS = 180
export const MAX_ANSWER_BYTES = 16 * 1024

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const
export type ChildThinking = (typeof THINKING_LEVELS)[number]

export function isThinkingLevel(value: string): value is ChildThinking {
  return (THINKING_LEVELS as readonly string[]).includes(value)
}

/** Parse `provider/id`; undefined means inherit the parent's model. */
export function parseModelRef(
  ref: string | undefined,
): { provider: string; id: string } | undefined | string {
  if (ref === undefined) return undefined
  const slash = ref.indexOf("/")
  if (slash <= 0 || slash === ref.length - 1)
    return `model must be written provider/id (got "${ref}")`
  return { provider: ref.slice(0, slash), id: ref.slice(slash + 1) }
}

export type ProviderPolicy = "same-provider" | "allowlist" | "any-authenticated"

type ModelId = { provider: string; id: string }

/** `provider`, `provider/*` or `provider/id`, as written in allowedModels. */
export function matchesModel(model: ModelId, entry: string): boolean {
  const slash = entry.indexOf("/")
  if (slash < 0) return entry === model.provider
  const provider = entry.slice(0, slash)
  const id = entry.slice(slash + 1)
  return provider === model.provider && (id === "*" || id === model.id)
}

/**
 * Why a child may not use `model`, or undefined when it may. The child sends the task, project
 * instructions and file contents to that model's service, so leaving the parent's provider is the
 * user's decision (`providerPolicy`, user config only), never a persona's or a project's. A
 * scoped model list (--models) narrows it further. The parent's own model is always allowed.
 */
export function modelRefusal(
  model: ModelId,
  options: {
    parent: ModelId | undefined
    policy: ProviderPolicy
    allowedModels: readonly string[]
    scoped: readonly ModelId[]
    hasAuth: boolean
  },
): string | undefined {
  const { parent, policy } = options
  const name = `${model.provider}/${model.id}`
  if (parent && parent.provider === model.provider && parent.id === model.id) return undefined
  if (
    options.scoped.length > 0 &&
    !options.scoped.some((item) => item.provider === model.provider && item.id === model.id)
  )
    return `model ${name} is not in this session's scoped models`
  if (parent?.provider === model.provider) return undefined
  if (policy === "allowlist") {
    return options.allowedModels.some((entry) => matchesModel(model, entry))
      ? undefined
      : `model ${name} is not in allowedModels of epicy/subagents.json`
  }
  if (policy === "any-authenticated")
    return options.hasAuth ? undefined : `no credentials for provider ${model.provider}`
  return `providerPolicy "same-provider" keeps children on ${parent?.provider ?? "the parent's provider"}; set providerPolicy "allowlist" with allowedModels (or "any-authenticated") in epicy/subagents.json to use ${name}`
}

/** Text blocks of one assistant message, ignoring thinking and tool calls. */
export function extractAssistantText(content: unknown): string {
  if (!Array.isArray(content)) return ""
  return content
    .map((block: { type?: unknown; text?: unknown }) =>
      block?.type === "text" && typeof block.text === "string" ? block.text : "",
    )
    .join("")
}

const tokenOrNull = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null

/** Add one provider usage block, keeping unknown totals null instead of zero. */
export function addTokens(
  total: ChildTokens,
  usage:
    | {
        input?: unknown
        output?: unknown
        cacheRead?: unknown
        cacheWrite?: unknown
      }
    | undefined,
): ChildTokens {
  const add = (sum: number | null, value: unknown): number | null => {
    const number = tokenOrNull(value)
    if (number === null) return sum
    return (sum ?? 0) + number
  }
  return {
    input: add(total.input, usage?.input),
    output: add(total.output, usage?.output),
    cacheRead: add(total.cacheRead, usage?.cacheRead),
    cacheWrite: add(total.cacheWrite, usage?.cacheWrite),
  }
}

/** Outcome of one child from what it managed to return and how it stopped. */
export function childOutcome(input: {
  text: string
  cancelled: boolean
  limitHit: boolean
  stopReason: string | undefined
  error: boolean
}): ChildOutcome {
  if (input.cancelled) return "cancelled"
  const hasText = input.text.trim() !== ""
  // Reaching a budget always returns what was collected as partial, even before a final answer.
  if (input.limitHit) return "partial"
  if (!hasText) return "failed"
  if (input.stopReason === "length") return "partial"
  if (input.error || input.stopReason === "error" || input.stopReason === "aborted")
    return "partial"
  return "completed"
}

/** Join persona instructions with each project AGENTS.md once, for local personas only. */
export function buildSystemPrompt(
  instructions: string,
  agentsFiles: readonly { path: string; content: string }[],
  includeAgents: boolean,
): string {
  if (!includeAgents || agentsFiles.length === 0) return instructions
  const seen = new Set<string>()
  const parts: string[] = [instructions]
  for (const file of agentsFiles) {
    const content = file.content.trim()
    if (content.length === 0 || seen.has(content)) continue
    seen.add(content)
    parts.push(`# Project instructions (${file.path})\n${content}`)
  }
  return parts.join("\n\n")
}
