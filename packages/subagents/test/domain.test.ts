import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import {
  DEFAULT_WEB_TOOLS,
  FORBIDDEN_TOOLS,
  BUILT_IN_PERSONAS,
  guardAllowsTool,
  READ_ONLY,
  parsePersonaFile,
  type PersonaDef,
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
  MAX_ANSWER_BYTES,
  modelAllowed,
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
  it("parses provider/id for any provider and rejects malformed refs", () => {
    expect(parseModelRef(undefined)).toBeUndefined()
    expect(parseModelRef("faux/other")).toEqual({ provider: "faux", id: "other" })
    expect(parseModelRef("openrouter/vendor/model:free")).toEqual({
      provider: "openrouter",
      id: "vendor/model:free",
    })
    expect(parseModelRef("faux/")).toContain("provider/id")
    expect(parseModelRef("/model")).toContain("provider/id")
    expect(parseModelRef("noslash")).toContain("provider/id")
  })

  it("allows the parent's model always, otherwise anything unless scoped models restrict it", () => {
    const parent = { provider: "a", id: "main" }
    const other = { provider: "b", id: "x" }
    expect(modelAllowed(other, [], parent)).toBe(true)
    expect(modelAllowed(other, [{ provider: "a", id: "main" }], parent)).toBe(false)
    expect(modelAllowed(other, [{ provider: "b", id: "x" }], parent)).toBe(true)
    expect(modelAllowed(parent, [{ provider: "b", id: "x" }], parent)).toBe(true)
    expect(modelAllowed(other, [{ provider: "b", id: "y" }], undefined)).toBe(false)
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

describe("custom personas (parsePersonaFile)", () => {
  const ok = (raw: string, origin: "user" | "project" = "user") => {
    const parsed = parsePersonaFile("doc-writer", raw, origin)
    if ("error" in parsed) throw new Error(parsed.error)
    return parsed
  }
  const err = (raw: string, name = "p") => {
    const parsed = parsePersonaFile(name, raw, "user")
    return "error" in parsed ? parsed.error : "no error"
  }

  it("reads tools, description, model, thinking and the body as instructions", () => {
    const def = ok(
      `---\ntools: read, grep\ndescription: "check docs"\nmodel: openrouter/vendor/m\nthinking: low\n---\nCheck the docs.\n`,
    )
    expect(def).toMatchObject({
      name: "doc-writer",
      tools: ["read", "grep"],
      description: "check docs",
      model: "openrouter/vendor/m",
      thinking: "low",
      origin: "user",
    })
    expect(def.instructions).toBe(
      "Check the docs.\n\nAnswer with: status (completed or partial), summary, evidence, open questions.",
    )
  })

  it("accepts a list in brackets, duplicates, CRLF and the web marker", () => {
    expect(ok("---\r\ntools: [read, ls, read]\r\n---\r\nBody").tools).toEqual(["read", "ls"])
    expect(ok("---\ntools: web\n---\nBody").tools).toBe("web")
    expect(ok("---\ntools: read\n---\nBody", "project").description).toBe(
      "custom persona (project)",
    )
  })

  it.each([
    ["no frontmatter", "just text", "needs a frontmatter"],
    ["no tools", "---\ndescription: x\n---\nBody", "tools is required"],
    ["a write tool", "---\ntools: read, bash\n---\nBody", "tools must be some of"],
    ["an empty tool list", "---\ntools:\n---\nBody", "tools must be some of"],
    ["web mixed with local", "---\ntools: web, read\n---\nBody", "tools must be some of"],
    [
      "an unknown key",
      "---\ntools: read\nmodell: x\n---\nBody",
      'unknown frontmatter key "modell"',
    ],
    ["a garbled line", "---\ntools: read\nnonsense\n---\nBody", "cannot read frontmatter line"],
    ["an empty body", "---\ntools: read\n---\n   \n", "body"],
  ])("rejects %s", (_name, raw, message) => {
    expect(err(raw)).toContain(message)
  })

  it("rejects a bad name and skips comment lines", () => {
    expect(err("---\ntools: read\n---\nB", "bad name")).toContain("not a valid persona name")
    expect(err("---\ntools: read\n---\nB", "1abc")).toContain("not a valid persona name")
    expect(ok("---\n# note\ntools: read\n---\nB").tools).toEqual(["read"])
  })

  it("resolves a custom persona: enabled by its file, narrowed by the parent's tools, can replace a built-in", () => {
    const def: PersonaDef = ok("---\ntools: read, grep, ls\nmodel: p/m\n---\nBody")
    const custom = { "doc-writer": def }
    expect(resolvePersona("doc-writer", { personas: [] }, ["read", "bash"], custom)).toMatchObject({
      ok: true,
      tools: ["read"],
      model: "p/m",
      origin: "user",
      web: false,
    })
    expect(resolvePersona("doc-writer", { personas: [] }, ["bash"], custom)).toMatchObject({
      ok: false,
    })
    const replaced = { explorer: { ...def, name: "explorer", tools: ["ls"] as const } }
    expect(resolvePersona("explorer", { personas: [] }, ["read", "ls"], replaced)).toMatchObject({
      ok: true,
      tools: ["ls"],
    })
    // Built-ins still need to be listed; a custom web persona still needs search and fetch.
    expect(resolvePersona("explorer", { personas: [] }, ["read"], {})).toMatchObject({ ok: false })
    const web = { researcher: { ...def, name: "researcher", tools: "web" as const } }
    expect(resolvePersona("researcher", { personas: [] }, ["web_search"], web)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("page fetch tool"),
    })
    expect(
      resolvePersona("researcher", { personas: [] }, ["web_search", "web_fetch"], web),
    ).toMatchObject({ ok: true, web: true })
  })
})

describe("fixed definitions", () => {
  it("keeps the built-in personas, read-only tools and forbidden tools exact", () => {
    expect(READ_ONLY).toEqual(["read", "grep", "find", "ls"])
    expect(FORBIDDEN_TOOLS).toEqual(["bash", "powershell", "write", "edit", "spawn_subagent"])
    expect(MAX_ANSWER_BYTES).toBe(16 * 1024)
    const report = "Answer with: status (completed or partial), summary, evidence, open questions."
    expect(Object.keys(BUILT_IN_PERSONAS)).toEqual(["explorer", "reviewer", "web_searcher"])
    expect(BUILT_IN_PERSONAS.explorer).toEqual({
      name: "explorer",
      tools: READ_ONLY,
      description: "explore local code and report files and symbols",
      instructions: `You are an explorer subagent: read the code and report what you found; never change a file. Evidence is a file and a symbol. ${report}`,
      origin: "built-in",
    })
    expect(BUILT_IN_PERSONAS.reviewer).toMatchObject({
      name: "reviewer",
      tools: READ_ONLY,
      description: "review a change independently: file, line, severity",
      origin: "built-in",
    })
    expect(BUILT_IN_PERSONAS.reviewer?.instructions).toBe(
      `You are a reviewer subagent: judge the change and the files it touches on your own; never run project code or change a file. Evidence is a file, a line and a severity. ${report}`,
    )
    expect(BUILT_IN_PERSONAS.web_searcher).toMatchObject({
      name: "web_searcher",
      tools: "web",
      description: "research external sources: URL, version, date",
      origin: "built-in",
    })
    expect(BUILT_IN_PERSONAS.web_searcher?.instructions).toBe(
      `You are a web_searcher subagent: research the question with your web tools and note where sources disagree. Evidence is a URL, a version and a date. ${report}`,
    )
  })

  it("never lets a persona hold a shell, a write or a nested spawn, even if the parent has them", () => {
    for (const forbidden of FORBIDDEN_TOOLS) {
      expect(
        resolvePersona("explorer", { personas: ["explorer"] }, ["read", forbidden]),
      ).toMatchObject({ ok: true, tools: ["read"] })
      expect(
        resolvePersona("web_searcher", { personas: ["web_searcher"], webTools: [forbidden] }, [
          forbidden,
        ]),
      ).toMatchObject({ ok: false, reason: expect.stringContaining("local tools") })
    }
    for (const local of ["apply_patch", "codemode", "tool_search"]) {
      expect(
        resolvePersona("web_searcher", { personas: ["web_searcher"], webTools: [local] }, [local]),
      ).toMatchObject({ ok: false, reason: expect.stringContaining(`(${local})`) })
    }
    expect(
      resolvePersona(
        "web_searcher",
        { personas: ["web_searcher"], webTools: ["web_search", "x_fetch"] },
        ["web_search", "x_fetch"],
      ),
    ).toEqual({
      ok: false,
      reason: "webTools must be web search or fetch tools (x_fetch)",
    })
  })
})

describe("guardAllowsTool details", () => {
  const restricted = (over: object = {}) => ({
    mode: "restricted" as const,
    allowTools: [] as string[],
    searchHosts: [] as string[],
    fetchHosts: [] as string[],
    ...over,
  })
  it.each([
    ["web_search", { searchHosts: ["*"] }, true],
    ["web_search", { searchHosts: ["exa"] }, true],
    ["web_search", { searchHosts: ["exa.ai"] }, true],
    ["web_search", { searchHosts: ["MCP.EXA.AI."] }, true],
    ["web_search", { searchHosts: ["web_search"] }, true],
    ["web_search", { searchHosts: ["example.com"] }, false],
    ["mcp__exa__web_search_exa", { searchHosts: ["exa"] }, true],
    ["mcp__exa__web_search_exa", { searchHosts: ["mcp__exa__web_search_exa"] }, true],
    ["xmcp__exa__search", { searchHosts: ["*"] }, false],
    ["mcp__other__search", { searchHosts: ["*"] }, false],
    ["web_fetch", { fetchHosts: ["example.com"] }, true],
    ["web_fetch", { fetchHosts: [""] }, false],
    ["web_fetch", { fetchHosts: [] }, false],
    ["web_click", { fetchHosts: ["example.com"] }, true],
    ["mcp__exa__crawling_exa", { fetchHosts: ["example.com"] }, true],
    ["xmcp__exa__fetch", { fetchHosts: ["example.com"] }, false],
    ["mcp__other__fetch", { fetchHosts: ["example.com"] }, false],
    ["web_find", {}, true],
    ["read", {}, true],
    ["bash", {}, false],
    ["unknown", {}, false],
    ["unknown", { allowTools: ["unknown"] }, true],
  ] as const)("%s with %o => %s", (tool, over, expected) => {
    expect(guardAllowsTool(tool, restricted(over))).toBe(expected)
  })
})

describe("parsePersonaFile details", () => {
  const parse = (raw: string) => parsePersonaFile("p", raw, "user")
  it("trims keys and values, strips quotes and keeps colons in values", () => {
    expect(
      parse("---\n  tools : read  \ndescription: \"a: b\"\nmodel: 'x/y'\n---\nB"),
    ).toMatchObject({
      tools: ["read"],
      description: "a: b",
      model: "x/y",
    })
    expect(parse("---\ntools: [\"read\", 'ls']\n---\nB")).toMatchObject({ tools: ["read", "ls"] })
    expect(parse("---\ntools: read,,ls, \n---\nB")).toMatchObject({ tools: ["read", "ls"] })
  })
  it("needs the frontmatter at the very start and a closing line", () => {
    expect("error" in parse("x\n---\ntools: read\n---\nB")).toBe(true)
    expect("error" in parse("---\ntools: read\nbody without closing")).toBe(true)
    expect(parse("---\ntools: read\n---\nB")).toMatchObject({
      instructions: expect.stringContaining("B"),
    })
    expect(parse("---\ntools: read\n---B")).toHaveProperty("error")
  })
  it("names the offending line and tools in error messages", () => {
    expect(parse("---\ntools: read\n:novalue\n---\nB")).toEqual({
      error: 'cannot read frontmatter line ":novalue"',
    })
    expect(parse("---\ntools: read, bash, write\n---\nB")).toEqual({
      error: "tools must be some of read, grep, find, ls, or web (got bash, write)",
    })
    expect(parse("---\ntools: ,\n---\nB")).toEqual({
      error: "tools must be some of read, grep, find, ls, or web (got nothing)",
    })
    expect(parse("---\ntools: read\n---\n")).toEqual({
      error: "the body (the persona's instructions) is empty",
    })
  })
  it("resolves the origin into the definition", () => {
    expect(parsePersonaFile("p", "---\ntools: read\n---\nB", "project")).toMatchObject({
      origin: "project",
    })
  })
})

describe("run helpers details", () => {
  it("does not treat a model of another provider with the same id as the parent's or scoped", () => {
    const parent = { provider: "a", id: "m" }
    expect(modelAllowed({ provider: "b", id: "m" }, [{ provider: "x", id: "y" }], parent)).toBe(
      false,
    )
    expect(modelAllowed({ provider: "a", id: "other" }, [{ provider: "x", id: "y" }], parent)).toBe(
      false,
    )
    expect(
      modelAllowed(
        { provider: "b", id: "m" },
        [
          { provider: "b", id: "other" },
          { provider: "other", id: "m" },
        ],
        undefined,
      ),
    ).toBe(false)
  })
  it("extracts only well-formed text blocks and counts only finite numbers as tokens", () => {
    expect(
      extractAssistantText([
        { type: "text", text: "a" },
        { type: "text", text: 5 },
        { type: "image", text: "no" },
        null,
        { text: "no type" },
      ]),
    ).toBe("a")
    expect(addTokens(EMPTY_TOKENS, { input: Number.NaN, output: "5" as never })).toEqual(
      EMPTY_TOKENS,
    )
    expect(addTokens(EMPTY_TOKENS, { input: Infinity })).toEqual(EMPTY_TOKENS)
  })
  it.each([
    [{ text: " ", cancelled: false, limitHit: false, stopReason: "stop", error: false }, "failed"],
    [{ text: "x", cancelled: false, limitHit: false, stopReason: "stop", error: true }, "partial"],
    [
      { text: "x", cancelled: false, limitHit: false, stopReason: "error", error: false },
      "partial",
    ],
    [
      { text: "x", cancelled: false, limitHit: false, stopReason: "aborted", error: false },
      "partial",
    ],
    [
      { text: "x", cancelled: false, limitHit: false, stopReason: "toolUse", error: false },
      "completed",
    ],
  ] as const)("outcome %o => %s", (input, outcome) => {
    expect(childOutcome(input)).toBe(outcome)
  })
  it("adds no AGENTS.md section when there is nothing to add", () => {
    expect(buildSystemPrompt("p", [{ path: "a", content: "x" }], false)).toBe("p")
    expect(buildSystemPrompt("p", [], true)).toBe("p")
    expect(buildSystemPrompt("p", [{ path: "a", content: "  " }], true)).toBe("p")
  })
})
