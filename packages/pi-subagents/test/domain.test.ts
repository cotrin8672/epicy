import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import { buildChildArgs, CHILD_PROMPT, childStatus, parseChildOutput } from "../src/domain/child.ts"
import { FORBIDDEN_TOOLS, resolvePersona } from "../src/domain/personas.ts"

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
  "web_fetch",
]
const enabled = {
  personas: ["explorer", "reviewer", "web_searcher"],
  webTools: ["web_search", "web_fetch"],
}

describe("resolvePersona (plan ch.11)", () => {
  it.each([
    ["explorer", ["read", "grep", "bash"], ["read", "grep"]],
    ["explorer", ["read", "search"], ["read", "search"]],
    ["reviewer", ["read", "ls", "bash", "write"], ["read", "ls"]],
    ["web_searcher", ["read", "web_search", "web_fetch"], ["web_search", "web_fetch"]],
  ])("%s with parent tools %o gets %o", (agent, parent, expected) => {
    expect(resolvePersona(agent, enabled, parent)).toMatchObject({ ok: true, tools: expected })
  })

  it.each([
    ["planner", enabled, ALL, "unknown persona"],
    ["explorer", { personas: ["reviewer"] }, ALL, "not listed in plugins.subagents.personas"],
    ["web_searcher", { personas: ["web_searcher"] }, ALL, "set plugins.subagents.webTools"],
    ["web_searcher", enabled, ["read", "web_fetch"], "no web_search"],
    [
      "web_searcher",
      { personas: ["web_searcher"], webTools: ["bash"] },
      ["bash"],
      "tool is active",
    ],
    ["explorer", enabled, ["bash", "write"], "tool is active"],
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
  ])("%s is refused (%o)", (agent, config, parent, reason) => {
    expect(resolvePersona(agent, config, parent)).toEqual({
      ok: false,
      reason: expect.stringContaining(reason),
    })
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

describe("buildChildArgs", () => {
  const base = {
    entry: "/pi/cli.js",
    tools: ["read", "grep"],
    instructions: "Be an explorer.",
  }
  const head = [
    "/pi/cli.js",
    "--mode",
    "json",
    "-p",
    "--no-session",
    "--tools",
    "read,grep",
    "--append-system-prompt",
    "Be an explorer.",
  ]
  const tail = ["--", CHILD_PROMPT]
  it.each([
    [{}, tail],
    [{ model: "p/m" }, ["--model", "p/m", ...tail]],
    [{ model: "p/m", thinking: "high" }, ["--model", "p/m:high", ...tail]],
    [{ thinking: "low" }, ["--thinking", "low", ...tail]],
    [{ noContextFiles: true }, ["--no-context-files", ...tail]],
  ])("%o", (over, expected) => {
    expect(buildChildArgs({ ...base, ...over })).toEqual([...head, ...expected])
  })
})

// A `pi --mode json` stream as docs/json.md describes it: a tool-call turn, then the answer.
const stream = [
  '{"type":"session","version":3,"id":"s1","cwd":"/w"}',
  '{"type":"message_end","message":{"role":"user","content":"explore"}}',
  '{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"look"}}',
  '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"looking"},{"type":"toolCall","id":"c1","name":"read","arguments":{}}],"stopReason":"toolUse"}}',
  '{"type":"message_end","message":{"role":"assistant","content":[{"type":"thinking","thinking":"hm"},{"type":"text","text":"status: completed"}],"stopReason":"stop"}}',
  '{"type":"agent_settled","aborted":false}',
].join("\n")

describe("parseChildOutput / childStatus", () => {
  it("takes the last answer and counts the model requests", async () => {
    expect(parseChildOutput(stream)).toEqual({
      text: "status: completed",
      requests: 2,
      stopReason: "stop",
      aborted: false,
    })
    expect(parseChildOutput(stream.replaceAll("\n", "\r\n")).requests).toBe(2)
  })
  it("ignores noise and empty output", async () => {
    expect(parseChildOutput("{nope\nplain text\n")).toEqual({
      text: "",
      requests: 0,
      stopReason: undefined,
      aborted: false,
    })
  })
  it.each([
    [{ text: "ok", stopReason: "stop", aborted: false }, 0, false, "completed"],
    [{ text: "ok", stopReason: "stop", aborted: false }, 2, false, "partial"],
    [{ text: "ok", stopReason: "length", aborted: false }, 0, false, "partial"],
    [{ text: "", stopReason: undefined, aborted: false }, 0, false, "failed"],
    [{ text: "ok", stopReason: "stop", aborted: false }, 0, true, "cancelled"],
    [{ text: "ok", stopReason: "stop", aborted: true }, 0, false, "cancelled"],
  ] as const)("%o exit %i cancelled %s => %s", (output, exitCode, cancelled, expected) => {
    expect(childStatus({ ...output, requests: 1 }, { exitCode, cancelled })).toBe(expected)
  })
})

describe("parseChildOutput: only the records the parent relies on (docs/json.md)", () => {
  it("counts one request per assistant message_end and reads aborted from agent_settled", () => {
    const lines = [
      '{"type":"message_update","message":{"role":"assistant","content":[{"type":"text","text":"draft"}]}}',
      '{"type":"message_end"}',
      '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"status: completed"}],"stopReason":"stop"}}',
      '{"type":"agent_settled","aborted":true}',
    ]
    expect(parseChildOutput(lines.join("\n"))).toEqual({
      text: "status: completed",
      requests: 1,
      stopReason: "stop",
      aborted: true,
    })
  })
  it("does not take aborted from a record that is not agent_settled", () => {
    const line =
      '{"type":"message_end","aborted":true,"message":{"role":"assistant","content":[{"type":"text","text":"ok"}],"stopReason":"stop"}}'
    expect(parseChildOutput(line)).toMatchObject({ text: "ok", aborted: false })
  })
  it("ignores JSON lines that are not objects", () => {
    expect(parseChildOutput('null\n42\n"x"\n')).toEqual({
      text: "",
      requests: 0,
      stopReason: undefined,
      aborted: false,
    })
  })
  it("keeps only text blocks whose text is a string", () => {
    const line =
      '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":42},{"type":"thinking","text":"internal"},null],"stopReason":"stop"}}'
    expect(parseChildOutput(line).text).toBe("")
  })
  it("treats a non-string stopReason as unknown", () => {
    expect(
      parseChildOutput(
        '{"type":"message_end","message":{"role":"assistant","content":[],"stopReason":null}}',
      ).stopReason,
    ).toBeUndefined()
  })
  it("treats a whitespace-only answer as no answer", () => {
    expect(
      childStatus(
        { text: " \n", requests: 1, stopReason: "stop", aborted: false },
        { exitCode: 0, cancelled: false },
      ),
    ).toBe("failed")
  })
})
