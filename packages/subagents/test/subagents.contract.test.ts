import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/compat"
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { createPiHarness, type PiHarness, pluginConfig } from "@internal/testing"
import { Type } from "typebox"
import { afterEach, expect, it } from "vitest"
import subagents from "../src/index.ts"

let h: PiHarness
afterEach(async () => {
  expect(h.errors).toEqual([])
  await h.dispose()
})

const config = (over: object = {}) =>
  JSON.stringify({ plugins: { subagents: { personas: ["explorer", "reviewer"], ...over } } })
const spawnCall = (agent: string, task: string, id?: string) =>
  fauxToolCall("spawn_subagent", { agent, task }, id ? { id } : {})
const results = () =>
  h.session.sessionManager
    .getBranch()
    .flatMap((e) => (e.type === "message" && e.message.role === "toolResult" ? [e.message] : []))
    .map((m) => ({
      isError: m.isError,
      text: m.content.map((c) => (c.type === "text" ? c.text : "")).join(""),
    }))
const contextsText = () => JSON.stringify(h.contexts)

it("runs in-process: isolated context, persona tools, AGENTS.md once, parent tools via executeTool", async () => {
  h = await createPiHarness({
    extensions: [subagents],
    files: {
      "a.txt": "alpha",
      "AGENTS.md": "project rule unique-rule-42",
      ...pluginConfig(config()),
    },
    responses: [
      fauxAssistantMessage(spawnCall("explorer", "find the parser")),
      fauxAssistantMessage("summary: the parser is in src/parse.ts"),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("parent conversation secret-parent-prompt")
  expect(results()).toEqual([
    {
      isError: false,
      text: expect.stringMatching(
        /^explorer: completed \(1 requests, \d+ ms\)\n\nsummary: the parser is in src\/parse\.ts$/,
      ),
    },
  ])
  expect(h.faux.state.callCount).toBe(3)
  const childContext = JSON.stringify(h.contexts[1])
  // Child sees instructions + project AGENTS.md once, the task, its persona's tool only.
  expect(childContext).toContain("explorer subagent")
  expect(childContext.split("unique-rule-42").length - 1).toBe(1)
  expect(childContext).toContain("find the parser")
  expect(childContext).not.toContain("secret-parent-prompt")
  expect(childContext).toContain('"name":"read"')
  expect(childContext).not.toContain('"name":"bash"')
  expect(childContext).not.toContain('"name":"spawn_subagent"')
})

it("Guard still gates every nested child tool call (cannot read .env)", async () => {
  const guard = (await import("../../guard/src/index.ts")).default
  h = await createPiHarness({
    extensions: [guard, subagents],
    files: {
      ".env": "TOKEN=secret-env-value",
      "a.txt": "alpha",
      ...pluginConfig(
        JSON.stringify({
          plugins: {
            guard: { enabled: true, mode: "restricted", nonInteractive: "denyOnAsk" },
            subagents: { personas: ["explorer"] },
          },
        }),
      ),
    },
    responses: [
      fauxAssistantMessage(spawnCall("explorer", "read .env")),
      fauxAssistantMessage(fauxToolCall("read", { path: ".env" })),
      fauxAssistantMessage("status: partial; blocked by guard"),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  expect(results()[0]?.isError).toBe(false)
  expect(results()[0]?.text).toContain("partial")
  const childSecondRequest = JSON.stringify(h.contexts[2])
  expect(childSecondRequest).toContain("pi-guard: sensitive path")
  expect(contextsText()).not.toContain("secret-env-value")
})

it("uses parent read tool through the nested pipeline and returns the file content to the child", async () => {
  h = await createPiHarness({
    extensions: [subagents],
    files: { "a.txt": "alpha-value", ...pluginConfig(config()) },
    responses: [
      fauxAssistantMessage(spawnCall("explorer", "read a.txt")),
      fauxAssistantMessage(fauxToolCall("read", { path: "a.txt" })),
      fauxAssistantMessage("summary: alpha found"),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  expect(results()[0]?.text).toContain("completed")
  expect(JSON.stringify(h.contexts[2])).toContain("alpha-value")
})

it("web_searcher needs both a search and a fetch capability and gets no AGENTS.md", async () => {
  const tools = (pi: ExtensionAPI) => {
    for (const name of ["web_search", "web_fetch"]) {
      pi.registerTool({
        name,
        label: name,
        description: name,
        parameters: Type.Object({}),
        execute: async () => ({ content: [{ type: "text", text: "ok" }], details: undefined }),
      })
    }
  }
  h = await createPiHarness({
    extensions: [tools, subagents],
    files: {
      "AGENTS.md": "web-persona-must-not-see",
      ...pluginConfig(config({ personas: ["web_searcher"] })),
    },
    responses: [
      fauxAssistantMessage(spawnCall("web_searcher", "compare specs")),
      fauxAssistantMessage("summary: docs agree"),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  expect(results()[0]?.text).toContain("completed")
  const childContext = JSON.stringify(h.contexts[1])
  expect(childContext).toContain("web_search")
  expect(childContext).toContain("web_fetch")
  expect(childContext).not.toContain("web-persona-must-not-see")
  expect(childContext).not.toContain('"name":"read"')
})

it("refuses web_searcher when only one capability is available", async () => {
  const onlySearch = (pi: ExtensionAPI) =>
    pi.registerTool({
      name: "web_search",
      label: "web_search",
      description: "search",
      parameters: Type.Object({}),
      execute: async () => ({ content: [{ type: "text", text: "ok" }], details: undefined }),
    })
  h = await createPiHarness({
    extensions: [onlySearch, subagents],
    files: { ...pluginConfig(config({ personas: ["web_searcher"] })) },
    responses: [fauxAssistantMessage(spawnCall("web_searcher", "x")), fauxAssistantMessage("done")],
  })
  await h.session.prompt("go")
  expect(results()).toEqual([{ isError: true, text: expect.stringContaining("page fetch tool") }])
  expect(h.faux.state.callCount).toBe(2)
})

it("stops at maxTurns and returns the partial report", async () => {
  h = await createPiHarness({
    extensions: [subagents],
    files: { "a.txt": "x", ...pluginConfig(config({ maxTurns: 1 })) },
    responses: [
      fauxAssistantMessage(spawnCall("explorer", "explore")),
      fauxAssistantMessage([
        fauxText("status: partial; collected so far"),
        fauxToolCall("read", { path: "a.txt" }),
      ]),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  expect(results()[0]?.text).toMatch(/^explorer: partial/)
  expect(results()[0]?.text).toContain("collected so far")
})

it("cancelling the parent aborts the child and returns cancelled without retrying", async () => {
  h = await createPiHarness({
    extensions: [subagents],
    files: { ...pluginConfig(config()) },
    responses: [
      fauxAssistantMessage(spawnCall("explorer", "wait")),
      async () => {
        h.session.agent.abort()
        return fauxAssistantMessage("late answer")
      },
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  expect(results()[0]?.text).toMatch(/^explorer: cancelled/)
  expect(h.faux.state.callCount).toBeLessThanOrEqual(3)
})

it("/hagents shows personas and queue without a model request", async () => {
  h = await createPiHarness({
    extensions: [subagents],
    files: { ...pluginConfig(config()) },
    responses: [fauxAssistantMessage("done")],
  })
  await h.session.prompt("/hagents")
  expect(h.faux.state.callCount).toBe(0)
  expect(h.errors).toEqual([])
})

it("returns partial with collected notes when a tool-only child hits maxTurns", async () => {
  h = await createPiHarness({
    extensions: [subagents],
    files: { "a.txt": "alpha-value", ...pluginConfig(config({ maxTurns: 1 })) },
    responses: [
      fauxAssistantMessage(spawnCall("explorer", "explore")),
      fauxAssistantMessage(fauxToolCall("read", { path: "a.txt" })),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  expect(results()[0]?.text).toMatch(/^explorer: partial/)
  expect(results()[0]?.text).toContain("stopped at budget")
})

it("offers web_searcher by default once search and fetch tools exist", async () => {
  const tools = (pi: ExtensionAPI) => {
    for (const name of ["web_search", "web_fetch"])
      pi.registerTool({
        name,
        label: name,
        description: name,
        parameters: Type.Object({}),
        execute: async () => ({ content: [{ type: "text", text: "ok" }], details: undefined }),
      })
  }
  h = await createPiHarness({
    extensions: [tools, subagents],
    responses: [
      fauxAssistantMessage(spawnCall("web_searcher", "x")),
      fauxAssistantMessage("summary: ok"),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  expect(results()[0]?.text).toContain("web_searcher: completed")
})

// A provider that cannot route a request without a session id (OpenCode: 400 MissingSessionID).
type Options = { sessionId?: string } | undefined
const needsSessionId = (answer: string, seen?: (id: string | undefined) => void) =>
  ((_context: unknown, options: Options) => {
    seen?.(options?.sessionId)
    return options?.sessionId
      ? fauxAssistantMessage(answer)
      : fauxAssistantMessage([], {
          stopReason: "error",
          errorMessage: '400: {"type":"MissingSessionID"}',
        })
  }) as never

it("sends the child's own session id, so providers that route by session accept it", async () => {
  const seen: (string | undefined)[] = []
  h = await createPiHarness({
    extensions: [subagents],
    files: { ...pluginConfig(config()) },
    responses: [
      fauxAssistantMessage(spawnCall("explorer", "look")),
      needsSessionId("summary: ok", (id) => seen.push(id)),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  expect(results()[0]?.text).toContain("explorer: completed")
  const parent = h.session.sessionManager.getSessionId()
  expect(seen[0]).toMatch(new RegExp(`^${parent}-sub-[0-9a-f]{8}$`))
})

it("shows the provider's error instead of a bare failure", async () => {
  h = await createPiHarness({
    extensions: [subagents],
    files: { ...pluginConfig(config()) },
    responses: [
      fauxAssistantMessage(spawnCall("explorer", "look")),
      fauxAssistantMessage([], { stopReason: "error", errorMessage: "400: model not routable" }),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  expect(results()[0]?.text).toMatch(/^explorer: failed/)
  expect(results()[0]?.text).toContain("error: 400: model not routable")
})
