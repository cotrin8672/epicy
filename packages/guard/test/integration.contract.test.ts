import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/compat"
import {
  createCodemodeExtension,
  type ExtensionAPI,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent"
import { createPiHarness, type PiHarness, pluginConfig } from "@internal/testing"
import { Type } from "typebox"
import { afterEach, expect, it, vi } from "vitest"
import adaptiveEdit from "../../adaptive-edit/src/index.ts"
import context from "../../context/src/index.ts"
import telemetry from "../../telemetry/src/index.ts"
import subagents from "../../subagents/src/index.ts"
import search from "../../search/src/index.ts"
import metering from "../../meter/src/index.ts"
import { telemetryDir } from "../../telemetry/src/store.ts"
import type { TelemetryRecord } from "../../telemetry/src/domain/records.ts"
import { createWeb } from "../../web/src/index.ts"
import type { FetchInit, FetchLike } from "../../web/src/adapters/http.ts"
import guard from "../src/index.ts"

const harnesses: PiHarness[] = []
afterEach(async () => {
  for (const h of harnesses.splice(0)) {
    expect(h.errors).toEqual([])
    await h.dispose()
  }
})

const harness = async (options: Parameters<typeof createPiHarness>[0]) => {
  const h = await createPiHarness(options)
  harnesses.push(h)
  return h
}

const resultsFor = (h: PiHarness) =>
  h.session.sessionManager.getBranch().flatMap((e) =>
    e.type === "message" && e.message.role === "toolResult"
      ? [
          {
            tool: e.message.toolName,
            isError: e.message.isError,
            text: e.message.content.map((c) => (c.type === "text" ? c.text : "")).join(""),
          },
        ]
      : [],
  )

const guardConfig = (guardPlugins: object) =>
  JSON.stringify({
    plugins: {
      guard: { enabled: true, mode: "trusted", nonInteractive: "denyOnAsk", ...guardPlugins },
    },
  })

it("Guard × Code Mode: a script cannot bypass the guard through nested tool calls", async () => {
  const h = await harness({
    extensions: [createCodemodeExtension(), guard],
    settings: { defaultTools: ["+codemode"] },
    files: {
      ".env": "CODEmodeSecret=1",
      ...pluginConfig(guardConfig({ mode: "restricted", allowTools: ["codemode"] })),
    },
    responses: [
      fauxAssistantMessage(
        fauxToolCall("codemode", { code: 'return await tools.read({ path: ".env" })' }),
      ),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  const [result] = resultsFor(h)
  expect(result?.text).toContain("pi-guard: sensitive path")
  expect(JSON.stringify(h.contexts)).not.toContain("CODEmodeSecret")
})

it("Guard × Web: internal URLs are refused by the guard before any fetch", async () => {
  const calls: string[] = []
  const fetch: FetchLike = async (url) => {
    calls.push(url)
    if (url === "https://example.com/")
      return new Response("<p>public page</p>", { headers: { "content-type": "text/html" } })
    throw new Error(`unexpected ${url}`)
  }
  const h = await harness({
    extensions: [
      guard,
      createWeb({ refTag: () => "t", fetch, lookup: async () => ["93.184.216.34"] }),
    ],
    files: {
      ...pluginConfig(
        JSON.stringify({
          plugins: {
            web: { enabled: true },
            guard: { enabled: true, mode: "trusted", nonInteractive: "denyOnAsk" },
          },
        }),
      ),
    },
    responses: [
      fauxAssistantMessage(fauxToolCall("web_fetch", { url: "https://127.0.0.1/" })),
      fauxAssistantMessage(fauxToolCall("web_fetch", { url: "https://example.com/" })),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  const [blocked, allowed] = resultsFor(h)
  expect(blocked).toMatchObject({
    isError: true,
    text: expect.stringContaining("pi-guard: local network fetch is not allowed"),
  })
  expect(allowed?.isError).toBe(false)
  expect(allowed?.text).toContain("public page")
  expect(calls).toEqual(["https://example.com/"])
})

function fakeWebInternet(options: { hangOnPage?: boolean; page?: string } = {}) {
  const calls: { url: string; init: FetchInit }[] = []
  let onPage: (() => void) | undefined
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, init })
    if (url === "https://mcp.exa.ai/mcp") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify([
                  {
                    title: "Rust release",
                    url: "https://example.com/rust",
                    snippet: "breaking changes",
                  },
                ]),
              },
            ],
          },
        }),
        { headers: { "content-type": "application/json" } },
      )
    }
    if (url === "https://example.com/rust") {
      if (options.hangOnPage) {
        onPage?.()
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener(
            "abort",
            () => reject(init.signal.reason ?? new Error("aborted")),
            { once: true },
          )
        })
      }
      return new Response(
        options.page ??
          "<html><body><article><p>Breaking changes details page</p></article></body></html>",
        { headers: { "content-type": "text/html" } },
      )
    }
    throw new Error(`unexpected request ${url}`)
  }
  return {
    fetch,
    calls,
    lookup: async () => ["93.184.216.34"],
    setOnPage: (fn: () => void) => (onPage = fn),
  }
}

it("Web × Subagents: web_searcher searches, fetches and reports through the parent tools", async () => {
  const net = fakeWebInternet()
  const h = await harness({
    extensions: [createWeb({ refTag: () => "t", fetch: net.fetch, lookup: net.lookup }), subagents],
    files: {
      ...pluginConfig(
        JSON.stringify({
          plugins: {
            web: { enabled: true },
            subagents: { personas: ["web_searcher"], webTools: ["web_search", "web_fetch"] },
          },
        }),
      ),
    },
    responses: [
      fauxAssistantMessage(
        fauxToolCall("spawn_subagent", { agent: "web_searcher", task: "research Rust" }),
      ),
      fauxAssistantMessage(fauxToolCall("web_search", { queries: ["Rust release"] })),
      fauxAssistantMessage(fauxToolCall("web_fetch", { ref: "t:search0" })),
      fauxAssistantMessage(
        "status: completed; summary: Rust release found; evidence: https://example.com/rust",
      ),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  const [result] = resultsFor(h)
  expect(result).toMatchObject({
    isError: false,
    text: expect.stringMatching(/^web_searcher: completed \(3 requests, \d+ ms\)/),
  })
  expect(result?.text).toContain("https://example.com/rust")
  expect(net.calls.map((call) => call.url)).toEqual([
    "https://mcp.exa.ai/mcp",
    "https://example.com/rust",
  ])
})

it("Web × Subagents: cancelling the parent aborts an in-flight fetch and child", async () => {
  const net = fakeWebInternet({ hangOnPage: true })
  const h = await harness({
    extensions: [createWeb({ refTag: () => "t", fetch: net.fetch, lookup: net.lookup }), subagents],
    files: {
      ...pluginConfig(
        JSON.stringify({
          plugins: {
            web: { enabled: true },
            subagents: { personas: ["web_searcher"], webTools: ["web_search", "web_fetch"] },
          },
        }),
      ),
    },
    responses: [
      fauxAssistantMessage(
        fauxToolCall("spawn_subagent", { agent: "web_searcher", task: "research" }),
      ),
      fauxAssistantMessage(fauxToolCall("web_search", { queries: ["Rust release"] })),
      fauxAssistantMessage(fauxToolCall("web_fetch", { ref: "t:search0" })),
      fauxAssistantMessage("done"),
    ],
  })
  let aborted = false
  net.setOnPage(() => {
    const signal = net.calls.at(-1)?.init.signal
    signal?.addEventListener("abort", () => (aborted = true), { once: true })
    queueMicrotask(() => h.session.agent.abort())
  })
  await h.session.prompt("go")
  const [result] = resultsFor(h)
  expect(result?.text).toMatch(/^web_searcher: cancelled/)
  expect(aborted).toBe(true)
  expect(net.calls.map((call) => call.url)).toEqual([
    "https://mcp.exa.ai/mcp",
    "https://example.com/rust",
  ])
})

it("Web × Context × Guard: masked search results stay rereadable via refs while .env stays guarded", async () => {
  const bigSnippet = "breaking changes details ".repeat(2000) // ~52k chars
  const fetch: FetchLike = async (url) => {
    if (url === "https://mcp.exa.ai/mcp") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify([
                  { title: "Rust", url: "https://example.com/rust", snippet: bigSnippet },
                ]),
              },
            ],
          },
        }),
        { headers: { "content-type": "application/json" } },
      )
    }
    if (url === "https://example.com/rust") {
      return new Response("<article><p>Refetched after masking</p></article>", {
        headers: { "content-type": "text/html" },
      })
    }
    throw new Error(`unexpected ${url}`)
  }
  const h = await harness({
    extensions: [
      guard,
      context,
      createWeb({ refTag: () => "t", fetch, lookup: async () => ["93.184.216.34"] }),
    ],
    settings: { compaction: { enabled: true, reserveTokens: 112_000, keepRecentTokens: 0 } },
    files: {
      ".env": "AfterMaskSecret=1",
      ...pluginConfig(
        JSON.stringify({
          plugins: {
            guard: { enabled: true, mode: "trusted", nonInteractive: "denyOnAsk" },
            web: { enabled: true },
            context: {
              enabled: true,
              mode: "apply",
              lookback: 8,
              leadTurns: 3,
              minSavedTurns: 2,
              maxBatchesPerEpoch: 1,
            },
          },
        }),
      ),
    },
    responses: [
      fauxAssistantMessage(
        fauxToolCall("web_search", { queries: ["one"], responseLength: "long" }),
      ),
      fauxAssistantMessage(
        fauxToolCall("web_search", { queries: ["two"], responseLength: "long" }),
      ),
      fauxAssistantMessage(fauxToolCall("ls", { path: "." })),
      fauxAssistantMessage(fauxToolCall("web_fetch", { ref: "t:search0" })),
      fauxAssistantMessage(fauxToolCall("read", { path: ".env" })),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  const [, , , fetched, denied] = resultsFor(h)
  expect(fetched?.isError).toBe(false)
  expect(fetched?.text).toContain("Refetched after masking")
  expect(denied).toMatchObject({
    isError: true,
    text: expect.stringContaining("pi-guard: sensitive path"),
  })
  const branch = h.session.sessionManager.getBranch()
  const firstEdit = branch.findIndex((entry) => entry.type === "context_edit")
  const fetchCall = branch.findIndex(
    (entry) =>
      entry.type === "message" &&
      entry.message.role === "assistant" &&
      entry.message.content.some(
        (block) => block.type === "toolCall" && block.name === "web_fetch",
      ),
  )
  expect(firstEdit).toBeGreaterThan(-1)
  expect(fetchCall).toBeGreaterThan(firstEdit)
  const projections = h.session.sessionManager
    .buildSessionProjection()
    .messages.map((message) => JSON.stringify("content" in message ? message.content : undefined))
    .join("\n")
  expect(projections).toContain("[Earlier web_search result omitted.")
  expect(projections).not.toContain("breaking changes details breaking")
  expect(JSON.stringify(h.contexts)).not.toContain("AfterMaskSecret")
})

async function telemetryRecords(h: PiHarness): Promise<TelemetryRecord[]> {
  const dir = telemetryDir(h.dir)
  return vi.waitFor(async () => {
    const [name] = await readdir(dir)
    if (!name) throw new Error("no telemetry file yet")
    return (await readFile(join(dir, name), "utf8"))
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as TelemetryRecord)
  })
}

it("Search × Subagents: an explorer reuses the parent grep (epicy/search) through the nested pipeline", async () => {
  const h = await harness({
    extensions: [search, subagents],
    files: {
      "code.txt": "alpha\nneedle here\nomega\n",
      ...pluginConfig(
        JSON.stringify({
          plugins: {
            search: { enabled: true, limit: 50, perFile: 5 },
            subagents: { personas: ["explorer"] },
          },
        }),
      ),
    },
    responses: [
      fauxAssistantMessage(
        fauxToolCall("spawn_subagent", { agent: "explorer", task: "find needle" }),
      ),
      fauxAssistantMessage(fauxToolCall("grep", { pattern: "needle" })),
      fauxAssistantMessage("status: completed; evidence: code.txt:2"),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  const [result] = resultsFor(h)
  expect(result).toMatchObject({
    isError: false,
    text: expect.stringMatching(/^explorer: completed \(2 requests/),
  })
  // The result carries epicy/search's own header, not Pi's grep format.
  expect(JSON.stringify(h.contexts[2])).toContain("1 match in 1 file")
  expect(JSON.stringify(h.contexts[2])).toContain("needle here")
})

it("Context × Telemetry × Subagents: records decisions, masks and child usage without double counting", async () => {
  const big = "line of text\n".repeat(4000)
  const h = await harness({
    extensions: [context, telemetry, subagents],
    settings: { compaction: { enabled: true, reserveTokens: 112_000, keepRecentTokens: 0 } },
    files: {
      "big.txt": big,
      "big2.txt": big,
      ...pluginConfig(
        JSON.stringify({
          plugins: {
            telemetry: { enabled: true, retentionDays: 14 },
            context: {
              enabled: true,
              mode: "apply",
              lookback: 8,
              leadTurns: 3,
              minSavedTurns: 2,
              maxBatchesPerEpoch: 1,
            },
            subagents: { personas: ["explorer"] },
          },
        }),
      ),
    },
    responses: [
      fauxAssistantMessage(fauxToolCall("read", { path: "big.txt" })),
      fauxAssistantMessage(fauxToolCall("read", { path: "big2.txt" })),
      fauxAssistantMessage(fauxToolCall("ls", { path: "." })),
      fauxAssistantMessage(fauxToolCall("spawn_subagent", { agent: "explorer", task: "look" })),
      fauxAssistantMessage("summary: ok"),
      fauxAssistantMessage(fauxToolCall("ls", { path: "." })),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  const records = await vi.waitFor(async () => {
    const found = await telemetryRecords(h)
    if (!found.some((r) => r.kind === "mask")) throw new Error("no mask record yet")
    if (!found.some((r) => r.kind === "child")) throw new Error("no child record yet")
    // The file is written in batches at turn ends: wait for the last parent response too.
    if (found.filter((r) => r.kind === "usage").length < 6) throw new Error("usage not flushed yet")
    return found
  })
  expect(records.some((r) => r.kind === "context" && r.mode === "apply")).toBe(true)
  expect(records.find((r) => r.kind === "mask")).toMatchObject({ mode: "apply" })
  const child = records.find((r) => r.kind === "child")
  expect(child).toMatchObject({
    kind: "child",
    role: "explorer",
    requests: 1,
    outcome: "completed",
  })
  // Parent usage records are only the parent's own assistant responses; the child is separate.
  expect(records.filter((r) => r.kind === "usage").length).toBe(6)
  expect(records.filter((r) => r.kind === "guard").length).toBe(0)
  expect(JSON.stringify(records)).not.toContain("line of text")
})

it("Adaptive Edit × Guard: a protected file is denied before editing, normal edit still works", async () => {
  const h = await harness({
    extensions: [guard, adaptiveEdit],
    files: {
      ".env": "KEEP=1\n",
      "note.txt": "alpha\nbeta\n",
      ...pluginConfig(
        JSON.stringify({
          plugins: {
            guard: { enabled: true, mode: "restricted", nonInteractive: "denyOnAsk" },
            "adaptive-edit": { format: "replace" },
          },
        }),
      ),
    },
    responses: [
      fauxAssistantMessage(
        fauxToolCall("edit", { path: ".env", old_string: "KEEP=1", new_string: "KEEP=2" }),
      ),
      fauxAssistantMessage(fauxToolCall("read", { path: "note.txt" })),
      fauxAssistantMessage(
        fauxToolCall("edit", { path: "note.txt", old_string: "beta", new_string: "gamma" }),
      ),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  const [denied, , edited] = resultsFor(h)
  expect(denied).toMatchObject({
    isError: true,
    text: expect.stringContaining("pi-guard: sensitive path"),
  })
  expect(edited).toMatchObject({ isError: false })
  expect(await readFile(join(h.dir, ".env"), "utf8")).toBe("KEEP=1\n")
  expect(await readFile(join(h.dir, "note.txt"), "utf8")).toBe("alpha\ngamma\n")
})

it("Adaptive Edit × Code Mode: parallel edits of one file through nested calls never corrupt it", async () => {
  const h = await harness({
    extensions: [createCodemodeExtension(), adaptiveEdit],
    settings: { defaultTools: ["+codemode"] },
    files: {
      "note.txt": "alpha\nbeta\n",
      "other.txt": "alpha\n",
      ...pluginConfig(JSON.stringify({ plugins: { "adaptive-edit": { format: "replace" } } })),
    },
    responses: [
      fauxAssistantMessage(fauxToolCall("read", { path: "note.txt" })),
      fauxAssistantMessage(
        fauxToolCall("codemode", {
          code: 'const results = await Promise.allSettled([tools.edit({ path: "note.txt", old_string: "alpha", new_string: "omega" }), tools.edit({ path: "note.txt", old_string: "beta", new_string: "gamma" })]); return results.map(r => r.status)',
        }),
      ),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  const codemodeResult = resultsFor(h).find((result) => result.tool === "codemode")
  expect(codemodeResult?.isError).toBe(false)
  const content = await readFile(join(h.dir, "note.txt"), "utf8")
  expect(content).toBe("omega\ngamma\n")
})

it("Subagents × Meter: parallel limit queues a third child and reports agents to the meter", async () => {
  const events: { running: number; queued: number; max: number }[] = []
  const watcher: ExtensionFactory = (pi: ExtensionAPI) => {
    pi.events.on("harness.v1.agents", (data) => {
      const event = data as { running: number; queued: number; max: number }
      events.push({ running: event.running, queued: event.queued, max: event.max })
    })
  }
  const h = await harness({
    extensions: [metering, subagents, watcher],
    files: {
      ...pluginConfig(
        JSON.stringify({
          plugins: { subagents: { personas: ["explorer"], parallel: 2 } },
        }),
      ),
    },
    responses: [
      fauxAssistantMessage([
        fauxToolCall("spawn_subagent", { agent: "explorer", task: "a" }, { id: "c1" }),
        fauxToolCall("spawn_subagent", { agent: "explorer", task: "b" }, { id: "c2" }),
        fauxToolCall("spawn_subagent", { agent: "explorer", task: "c" }, { id: "c3" }),
      ]),
      fauxAssistantMessage("summary: one"),
      fauxAssistantMessage("summary: two"),
      fauxAssistantMessage("summary: three"),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  expect(resultsFor(h)).toHaveLength(3)
  expect(resultsFor(h).every((result) => result.text.includes(": completed"))).toBe(true)
  expect(Math.max(...events.map((event) => event.running))).toBe(2)
  expect(events.some((event) => event.queued > 0)).toBe(true)
  const meterEntries = h.session.sessionManager
    .getBranch()
    .filter((e) => e.type === "custom_message" && e.customType === "harness.meter.v1")
  expect(JSON.stringify(meterEntries)).toContain("Agents 2/2")
})

it("Guard × Web: restricted mode allows configured hosts but denies metadata and unlisted hosts", async () => {
  const calls: string[] = []
  const fetch: FetchLike = async (url) => {
    calls.push(url)
    return new Response("<article><p>allowed page</p></article>", {
      headers: { "content-type": "text/html" },
    })
  }
  const h = await harness({
    extensions: [
      guard,
      createWeb({ refTag: () => "t", fetch, lookup: async () => ["93.184.216.34"] }),
    ],
    files: {
      ...pluginConfig(
        JSON.stringify({
          plugins: {
            web: { enabled: true },
            guard: {
              enabled: true,
              mode: "restricted",
              nonInteractive: "denyOnAsk",
              web: { fetchHosts: ["example.com"] },
            },
          },
        }),
      ),
    },
    responses: [
      fauxAssistantMessage(fauxToolCall("web_fetch", { url: "https://169.254.169.254/latest" })),
      fauxAssistantMessage(fauxToolCall("web_fetch", { url: "https://other.test/" })),
      fauxAssistantMessage(fauxToolCall("web_fetch", { url: "https://example.com/page" })),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  const [metadata, unlisted, allowed] = resultsFor(h)
  expect(metadata).toMatchObject({
    isError: true,
    text: expect.stringContaining("cloud metadata is not allowed"),
  })
  expect(unlisted).toMatchObject({
    isError: true,
    text: expect.stringContaining("fetch host is not configured"),
  })
  expect(allowed).toMatchObject({ isError: false, text: expect.stringContaining("allowed page") })
  expect(calls).toEqual(["https://example.com/page"])
})

it.each([
  [
    ["example.com"],
    false,
    "final: https://example.com/rust",
    ["https://mcp.exa.ai/mcp", "https://example.com/rust"],
  ],
  [
    ["docs.test"],
    true,
    "fetch host is not configured in restricted mode",
    ["https://mcp.exa.ai/mcp"],
  ],
])(
  "Guard × Web: restricted mode judges web_fetch({ref}) by the URL behind it (fetchHosts %o)",
  async (fetchHosts, denied, text, requested) => {
    const net = fakeWebInternet()
    const h = await harness({
      extensions: [guard, createWeb({ refTag: () => "t", fetch: net.fetch, lookup: net.lookup })],
      files: {
        ...pluginConfig(
          JSON.stringify({
            plugins: {
              web: { enabled: true },
              guard: {
                enabled: true,
                mode: "restricted",
                nonInteractive: "denyOnAsk",
                web: { searchHosts: ["exa"], fetchHosts },
              },
            },
          }),
        ),
      },
      responses: [
        fauxAssistantMessage(fauxToolCall("web_search", { queries: ["Rust release"] })),
        // A decoy url never decides: the ref is what web_fetch fetches.
        fauxAssistantMessage(
          fauxToolCall("web_fetch", { ref: "t:search0", url: "https://docs.test/" }),
        ),
        fauxAssistantMessage("done"),
      ],
    })
    await h.session.prompt("go")
    const [, fetched] = resultsFor(h)
    expect(fetched).toMatchObject({ isError: denied, text: expect.stringContaining(text) })
    expect(net.calls.map((call) => call.url)).toEqual(requested)
  },
)

it("Guard × Web: a redirect to a host Guard does not allow is refused before any request", async () => {
  const calls: string[] = []
  const fetch: FetchLike = async (url) => {
    calls.push(url)
    if (url === "https://example.com/start") {
      return new Response(null, { status: 302, headers: { location: "https://evil.test/" } })
    }
    return new Response("<p>should not reach</p>", { headers: { "content-type": "text/html" } })
  }
  const h = await harness({
    extensions: [guard, createWeb({ fetch, lookup: async () => ["93.184.216.34"] })],
    files: {
      ...pluginConfig(
        JSON.stringify({
          plugins: {
            web: { enabled: true },
            guard: {
              enabled: true,
              mode: "restricted",
              nonInteractive: "denyOnAsk",
              web: { fetchHosts: ["example.com"] },
            },
          },
        }),
      ),
    },
    responses: [
      fauxAssistantMessage(fauxToolCall("web_fetch", { url: "https://example.com/start" })),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  expect(resultsFor(h)[0]?.text).toContain(
    "redirect refused: pi-guard: fetch host is not configured in restricted mode",
  )
  expect(calls).toEqual(["https://example.com/start"])
})

it("Guard × Subagents: restricted Guard policy hides web_searcher unless search and fetch are allowed", async () => {
  const webTools: ExtensionFactory = (pi: ExtensionAPI) => {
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
  const h = await harness({
    extensions: [guard, webTools, subagents],
    files: {
      ...pluginConfig(
        JSON.stringify({
          plugins: {
            guard: { enabled: true, mode: "restricted", nonInteractive: "denyOnAsk" },
            subagents: { personas: ["web_searcher"] },
          },
        }),
      ),
    },
    responses: [
      fauxAssistantMessage(fauxToolCall("spawn_subagent", { agent: "web_searcher", task: "x" })),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  expect(resultsFor(h)).toEqual([
    { tool: "spawn_subagent", isError: true, text: expect.stringContaining("web search tool") },
  ])
  expect(h.faux.state.callCount).toBe(2)
})

it("Adaptive Edit × Code Mode: conflicting parallel edits and nested reads stay safe", async () => {
  const h = await harness({
    extensions: [createCodemodeExtension(), adaptiveEdit],
    settings: { defaultTools: ["+codemode"] },
    files: {
      "note.txt": "alpha\nbeta\n",
      "other.txt": "alpha\n",
      ...pluginConfig(JSON.stringify({ plugins: { "adaptive-edit": { format: "replace" } } })),
    },
    responses: [
      fauxAssistantMessage(fauxToolCall("read", { path: "note.txt" })),
      fauxAssistantMessage(
        fauxToolCall("codemode", {
          code: 'const r = await Promise.allSettled([tools.edit({ path: "note.txt", old_string: "beta", new_string: "gamma" }), tools.edit({ path: "note.txt", old_string: "beta", new_string: "delta" })]); return r.map(x => x.status)',
        }),
      ),
      fauxAssistantMessage(
        fauxToolCall("codemode", {
          code: 'await tools.read({ path: "other.txt" }); const r = await Promise.allSettled([tools.edit({ path: "other.txt", old_string: "alpha", new_string: "omega" })]); return r[0].status === "rejected" ? r[0].reason.message : "edited"',
        }),
      ),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  const results = resultsFor(h)
  const conflict = results.find((result) => result.tool === "codemode")
  expect(conflict?.isError).toBe(false)
  expect(conflict?.text).toContain("fulfilled")
  expect(conflict?.text).toContain("rejected")
  // The nested read inside codemode does not grant a write; the edit asks for a fresh read.
  expect(results.filter((result) => result.tool === "codemode")).toHaveLength(2)
  expect(results.filter((result) => result.tool === "codemode")[1]?.text).toContain("stale")
  expect(await readFile(join(h.dir, "note.txt"), "utf8")).toBe("alpha\ngamma\n")
  expect(await readFile(join(h.dir, "other.txt"), "utf8")).toBe("alpha\n")
})
