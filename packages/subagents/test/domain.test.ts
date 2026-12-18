import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import {
  DEFAULT_WEB_TOOLS,
  FORBIDDEN_TOOLS,
  guardAllowsTool,
  isWebFetchTool,
  isWebSearchTool,
  resolvePersona,
  webCapabilities,
} from "../src/domain/personas.ts"
import {
  addTokens,
  buildSystemPrompt,
  childOutcome,
  EMPTY_TOKENS,
  extractAssistantText,
  isThinkingLevel,
  parseModelRef,
} from "../src/domain/run.ts"

const ALL = [
  "read",
  "grep",
  "find",
  "ls",
  "search",
  "bash",
  "powershell",
  "write",
  "edit",
  "spawn_subagent",
  "web_search",
  "web_fetch",
  "web_find",
]
const enabled = { personas: ["explorer", "reviewer", "web_searcher"] }

describe("resolvePersona (plan 3.3: capability-based web persona)", () => {
  it.each([
    ["explorer", ["read", "grep", "bash"], ["read", "grep"]],
    ["explorer", ["read", "search", "grep"], ["read", "grep"]],
    ["reviewer", ["read", "ls", "bash", "write"], ["read", "ls"]],
    [
      "web_searcher",
      ["read", "web_search", "web_fetch", "web_find"],
      ["web_search", "web_fetch", "web_find"],
    ],
    ["web_searcher", ["web_search", "web_fetch"], ["web_search", "web_fetch"]],
  ])("%s with parent tools %o gets %o", (agent, parent, expected) => {
    expect(resolvePersona(agent, enabled, parent)).toMatchObject({ ok: true, tools: expected })
  })

  it.each([
    ["planner", enabled, ALL, "unknown persona"],
    [
      "explorer",
      { personas: ["reviewer"] },
      ALL,
      "is not listed in the personas of epicy/subagents.json",
    ],
    ["web_searcher", enabled, ["read", "web_fetch"], "web search tool"],
    ["web_searcher", enabled, ["read", "web_search"], "page fetch tool"],
    [
      "web_searcher",
      { personas: ["web_searcher"], webTools: ["bash"] },
      ["bash"],
      "must not include local tools (bash)",
    ],
    [
      "web_searcher",
      { personas: ["web_searcher"], webTools: ["read", "web_fetch"] },
      ALL,
      "must not include local tools (read)",
    ],
    [
      "web_searcher",
      { personas: ["web_searcher"], webTools: ["web_search", "apply_patch", "codemode"] },
      [...ALL, "apply_patch", "codemode"],
      "must not include local tools (apply_patch, codemode)",
    ],
    [
      "web_searcher",
      { personas: ["web_searcher"], webTools: [] },
      ALL,
      "set webTools in epicy/subagents.json",
    ],
    ["explorer", enabled, ["bash", "write"], "tool is active"],
    [
      "web_searcher",
      { personas: ["web_searcher"], webTools: ["web_search", "custom_fetch"] },
      [...ALL, "custom_fetch"],
      "must be web search or fetch tools (custom_fetch)",
    ],
  ])("%s is refused (%o)", (agent, config, parent, reason) => {
    expect(resolvePersona(agent, config, parent)).toEqual({
      ok: false,
      reason: expect.stringContaining(reason),
    })
  })

  it("uses the default web tool list when webTools is omitted", () => {
    const parent = ["read", ...DEFAULT_WEB_TOOLS]
    expect(resolvePersona("web_searcher", { personas: ["web_searcher"] }, parent)).toMatchObject({
      ok: true,
      tools: DEFAULT_WEB_TOOLS,
    })
  })

  it("recognizes web capabilities by function, not by count", () => {
    expect(webCapabilities(["read", "search", "web_search"])).toEqual({
      search: ["web_search"],
      fetch: [],
    })
    expect(webCapabilities(["mcp__exa__web_search_exa", "mcp__exa__crawling_exa"])).toEqual({
      search: ["mcp__exa__web_search_exa"],
      fetch: ["mcp__exa__crawling_exa"],
    })
    expect(isWebSearchTool("search")).toBe(false)
    expect(isWebSearchTool("read")).toBe(false)
    expect(isWebFetchTool("web_find")).toBe(false)
    expect(isWebFetchTool("read")).toBe(false)
    expect(webCapabilities(["web_search", "web_find"])).toEqual({
      search: ["web_search"],
      fetch: [],
    })
    expect(resolvePersona("web_searcher", enabled, ["web_search", "web_find"])).toEqual({
      ok: false,
      reason: expect.stringContaining("page fetch tool"),
    })
  })

  it("filters persona tools through Guard's restricted policy", () => {
    const trusted = { mode: "trusted" as const, allowTools: [], searchHosts: [], fetchHosts: [] }
    expect(guardAllowsTool("web_search", trusted)).toBe(true)
    const restricted = {
      mode: "restricted" as const,
      allowTools: [],
      searchHosts: [],
      fetchHosts: [],
    }
    expect(guardAllowsTool("read", restricted)).toBe(true)
    expect(guardAllowsTool("web_find", restricted)).toBe(true)
    expect(guardAllowsTool("web_search", restricted)).toBe(false)
    expect(guardAllowsTool("web_fetch", restricted)).toBe(false)
    expect(guardAllowsTool("web_search", { ...restricted, searchHosts: ["exa.ai"] })).toBe(true)
    expect(
      guardAllowsTool("mcp__exa__web_search_exa", { ...restricted, searchHosts: ["exa"] }),
    ).toBe(true)
    expect(guardAllowsTool("mcp__other__search", { ...restricted, searchHosts: ["*"] })).toBe(false)
    expect(
      guardAllowsTool("mcp__other__fetch", { ...restricted, fetchHosts: ["example.com"] }),
    ).toBe(false)
    expect(guardAllowsTool("web_fetch", { ...restricted, fetchHosts: ["example.com"] })).toBe(true)
    expect(guardAllowsTool("web_fetch", { ...restricted, allowTools: ["web_fetch"] })).toBe(true)
    expect(guardAllowsTool("read", { denyAll: true })).toBe(false)
    expect(guardAllowsTool("read", undefined)).toBe(true)
  })

  it("only ever narrows the parent's tools and never grants a forbidden one", async () => {
    const tools = fc.uniqueArray(fc.constantFrom(...ALL), { maxLength: 8 })
    await fc.assert(
      fc.property(
        fc.constantFrom("explorer", "reviewer", "web_searcher"),
        tools,
        tools,
        (name, parent, webTools) => {
          const resolved = resolvePersona(name, { personas: [name], webTools }, parent)
          const granted = resolved.ok ? resolved.tools : []
          expect(
            granted.every((tool) => parent.includes(tool) && !FORBIDDEN_TOOLS.includes(tool)),
          ).toBe(true)
        },
      ),
    )
  })
})

describe("run helpers", () => {
  it("parses a model ref only for the current provider", () => {
    expect(parseModelRef(undefined, "faux")).toBeUndefined()
    expect(parseModelRef("faux/other", "faux")).toEqual({ provider: "faux", id: "other" })
    expect(parseModelRef("other/model", "faux")).toContain("current provider")
    expect(parseModelRef("faux/", "faux")).toContain("current provider")
    expect(parseModelRef("noslash", "faux")).toContain("current provider")
  })

  it("extracts text blocks only and ignores thinking / tool calls", () => {
    expect(
      extractAssistantText([
        { type: "thinking", thinking: "hm" },
        { type: "text", text: "a" },
        { type: "toolCall", name: "read", arguments: {} },
        { type: "text", text: "b" },
      ]),
    ).toBe("ab")
    expect(extractAssistantText("not an array")).toBe("")
  })

  it("adds usage while keeping unknown sums null", () => {
    expect(addTokens(EMPTY_TOKENS, undefined)).toEqual(EMPTY_TOKENS)
    expect(
      addTokens(EMPTY_TOKENS, { input: 10, output: 5, cacheRead: null, cacheWrite: 2 }),
    ).toEqual({ input: 10, output: 5, cacheRead: null, cacheWrite: 2 })
    expect(
      addTokens({ input: 10, output: 5, cacheRead: null, cacheWrite: 2 }, { input: 3, output: 1 }),
    ).toEqual({ input: 13, output: 6, cacheRead: null, cacheWrite: 2 })
  })

  it.each([
    [
      { text: "ok", cancelled: false, limitHit: false, stopReason: "stop", error: false },
      "completed",
    ],
    [
      { text: "ok", cancelled: true, limitHit: false, stopReason: "stop", error: false },
      "cancelled",
    ],
    [{ text: "", cancelled: false, limitHit: false, stopReason: "stop", error: false }, "failed"],
    [
      { text: "partial", cancelled: false, limitHit: true, stopReason: "stop", error: false },
      "partial",
    ],
    [
      { text: "cut", cancelled: false, limitHit: false, stopReason: "length", error: false },
      "partial",
    ],
    [
      { text: "oops", cancelled: false, limitHit: false, stopReason: "error", error: true },
      "partial",
    ],
    [
      { text: "oops", cancelled: false, limitHit: false, stopReason: "aborted", error: false },
      "partial",
    ],
  ] as const)("%o => %s", (input, outcome) => {
    expect(childOutcome(input)).toBe(outcome)
  })

  it("validates thinking levels", () => {
    expect(isThinkingLevel("high")).toBe(true)
    expect(isThinkingLevel("off")).toBe(true)
    expect(isThinkingLevel("turbo")).toBe(false)
  })

  it("builds a system prompt with each AGENTS.md content once", () => {
    const files = [
      { path: "a/AGENTS.md", content: "rule one" },
      { path: "b/AGENTS.md", content: "rule one" },
      { path: "c/AGENTS.md", content: "rule two" },
      { path: "d/AGENTS.md", content: "  " },
    ]
    const prompt = buildSystemPrompt("persona", files, true)
    expect(prompt).toBe(
      "persona\n\n# Project instructions (a/AGENTS.md)\nrule one\n\n# Project instructions (c/AGENTS.md)\nrule two",
    )
    expect(buildSystemPrompt("persona", files, false)).toBe("persona")
    expect(buildSystemPrompt("persona", [], true)).toBe("persona")
  })
})
