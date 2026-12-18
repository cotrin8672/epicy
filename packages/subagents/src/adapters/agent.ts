import { randomUUID } from "node:crypto"
import {
  Agent,
  type AgentMessage,
  type AgentTool,
  type ThinkingLevel,
} from "@earendil-works/pi-agent-core"
import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent"
import {
  addTokens,
  type ChildOutcome,
  type ChildTokens,
  childOutcome,
  EMPTY_TOKENS,
  extractAssistantText,
} from "../domain/run.ts"

export type AgentRunInput = {
  ctx: ExtensionToolContext
  model: NonNullable<ExtensionToolContext["model"]>
  thinkingLevel: ThinkingLevel
  toolNames: readonly string[]
  systemPrompt: string
  task: string
  parentStop: AbortSignal
  maxTurns: number
  maxSeconds: number
}

export type AgentRunResult = {
  text: string
  requests: number
  stopReason: string | undefined
  tokens: ChildTokens
  startupMs: number | null
  /** The provider error text when a request failed: shown to the parent, never recorded. */
  errorMessage?: string | undefined
  outcome: ChildOutcome
  elapsedMs?: number
}

/** Child tools call the parent's tool pipeline (`ctx.executeTool`), so Guard and validation apply. */
function childTools(ctx: ExtensionToolContext, names: readonly string[]): AgentTool[] {
  return names.map((name) => {
    const definition = ctx.tools.find((tool) => tool.name === name)
    if (!definition) throw new Error(`tool ${name} is not available in this session`)
    return {
      name: definition.name,
      label: definition.label ?? definition.name,
      description: definition.description,
      parameters: definition.parameters,
      execute: async (_id, args, signal) => {
        const outcome = await ctx.executeTool(name, args, signal ? { signal } : undefined)
        return {
          content: outcome.result.content,
          details: outcome.result.details,
          isError: outcome.isError,
        }
      },
    }
  })
}

/** Run one persona in-process with the shared model/auth runtime and the parent's tool pipeline. */
export async function runAgentChild(input: AgentRunInput): Promise<AgentRunResult> {
  const startedAt = Date.now()
  const { ctx, model } = input
  const result: AgentRunResult = {
    text: "",
    requests: 0,
    stopReason: undefined,
    tokens: EMPTY_TOKENS,
    startupMs: null,
    outcome: "failed",
  }
  if (input.parentStop.aborted) {
    result.outcome = "cancelled"
    return result
  }
  const tools = childTools(ctx, input.toolNames)
  const agent = new Agent({
    // A child is its own conversation. Some providers cannot route a request without a session id
    // (OpenCode answers 400 MissingSessionID), and others key prompt caches on it.
    sessionId: `${ctx.sessionManager.getSessionId()}-sub-${randomUUID().slice(0, 8)}`,
    initialState: {
      model,
      thinkingLevel: input.thinkingLevel,
      systemPrompt: input.systemPrompt,
      tools,
    },
    streamFn: (streamModel, transcript, options) =>
      ctx.modelRegistry.streamSimple(streamModel, { messages: transcript.messages }, options),
    // Stop before the loop asks for another model response after a budget abort/cancel.
    finishTurn: () =>
      input.parentStop.aborted || limitHit || timeoutHit ? { action: "end" } : undefined,
  })

  let limitHit = false
  let timeoutHit = false
  let errorHit = false
  const collected: string[] = []
  let collectedChars = 0
  const abort = () => agent.abort()
  input.parentStop.addEventListener("abort", abort, { once: true })
  const timer = setTimeout(
    () => {
      timeoutHit = true
      agent.abort()
    },
    Math.max(1, input.maxSeconds) * 1000,
  )
  timer.unref?.()

  agent.subscribe((event) => {
    if (event.type === "message_start" && event.message.role === "assistant") {
      result.startupMs ??= Date.now() - startedAt
    }
    if (event.type === "message_end" && event.message.role === "toolResult") {
      const toolMessage = event.message as AgentMessage & { content?: unknown; toolName?: unknown }
      const toolText = extractAssistantText(toolMessage.content).trim()
      if (toolText && collectedChars < 4000) {
        const snippet = toolText.slice(0, Math.min(800, 4000 - collectedChars))
        const toolName = typeof toolMessage.toolName === "string" ? toolMessage.toolName : "tool"
        collected.push(`${toolName}: ${snippet}`)
        collectedChars += snippet.length
      }
      return
    }
    if (event.type !== "message_end" || event.message.role !== "assistant") return
    const message = event.message as AgentMessage & {
      role: "assistant"
      content: unknown
      stopReason?: string
      errorMessage?: string
      usage?: {
        input?: unknown
        output?: unknown
        cacheRead?: unknown
        cacheWrite?: unknown
      }
    }
    const text = extractAssistantText(message.content)
    const abortArtifact =
      message.stopReason === "aborted" && text === "" && typeof message.errorMessage === "string"
    if (!abortArtifact) {
      result.requests++
      if (text !== "") result.text = text
      result.stopReason = typeof message.stopReason === "string" ? message.stopReason : undefined
      result.tokens = addTokens(result.tokens, message.usage)
    }
    if (message.stopReason === "error") {
      errorHit = true
      if (typeof message.errorMessage === "string") result.errorMessage = message.errorMessage
    }
    const hasToolCall =
      Array.isArray(message.content) &&
      message.content.some((block: { type?: unknown }) => block?.type === "toolCall")
    if (hasToolCall && result.requests >= input.maxTurns) {
      limitHit = true
      agent.abort()
    }
  })

  try {
    await agent.prompt(input.task)
  } catch (error) {
    errorHit = true
    result.errorMessage ??= error instanceof Error ? error.message : String(error)
  } finally {
    clearTimeout(timer)
    input.parentStop.removeEventListener("abort", abort)
  }

  if (result.text.trim() === "" && (limitHit || timeoutHit)) {
    result.text =
      collected.length > 0
        ? `status: partial; stopped at budget after ${result.requests} requests\n${collected.join("\n")}`
        : `status: partial; stopped at budget after ${result.requests} requests`
  }
  result.outcome = childOutcome({
    text: result.text,
    cancelled: input.parentStop.aborted,
    limitHit: limitHit || timeoutHit,
    stopReason: result.stopReason,
    error: errorHit,
  })
  return result
}
