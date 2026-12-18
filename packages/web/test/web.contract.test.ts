import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/compat"
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { createPiHarness, type PiHarness, pluginConfig } from "@internal/testing"
import { Type } from "typebox"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { afterEach, expect, it } from "vitest"
import type { FetchInit, FetchLike } from "../src/adapters/http.ts"
import web, { createWeb } from "../src/index.ts"

let h: PiHarness
afterEach(async () => {
  expect(h.errors).toEqual([])
  await h.dispose()
})

// The harness temp dir is also the Pi agent dir, so this is the user-level epicy/<plugin>.json files.
const config = (enabled: boolean) => JSON.stringify({ plugins: { web: { enabled } } })

it.each([
  [false, false],
  [true, true],
])("enabled=%s registers web_fetch: %s", async (enabled, registered) => {
  h = await createPiHarness({
    extensions: [web],
    files: { ...pluginConfig(config(enabled)) },
    responses: [fauxAssistantMessage("done")],
  })
  expect(h.session.getActiveToolNames().includes("web_fetch")).toBe(registered)
})

it("does not replace an existing web_fetch", async () => {
  const existing = (pi: ExtensionAPI) =>
    pi.registerTool({
      name: "web_fetch",
      label: "web_fetch",
      description: "existing",
      parameters: Type.Object({ url: Type.String() }),
      execute: async () => ({
        content: [{ type: "text", text: "from the existing tool" }],
        details: undefined,
      }),
    })
  h = await createPiHarness({
    extensions: [existing, web],
    files: { ...pluginConfig(config(true)) },
    responses: [
      fauxAssistantMessage(fauxToolCall("web_fetch", { url: "https://example.com/" })),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  expect(JSON.stringify(h.contexts[1])).toContain("from the existing tool")
})

it("refuses a private address end to end, without network", async () => {
  h = await createPiHarness({
    extensions: [web],
    files: { ...pluginConfig(config(true)) },
    responses: [
      fauxAssistantMessage(fauxToolCall("web_fetch", { url: "https://127.0.0.1/" })),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  expect(JSON.stringify(h.contexts[1])).toContain("address 127.0.0.1 for 127.0.0.1 is not allowed")
})

const toolResults = () =>
  h.session.sessionManager
    .getBranch()
    .flatMap((e) =>
      e.type === "message" && e.message.role === "toolResult"
        ? [e.message.content.map((c) => (c.type === "text" ? c.text : "")).join("")]
        : [],
    )

function fakeInternet() {
  const calls: { url: string; init: FetchInit }[] = []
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
                    snippet: "breaking changes in Rust 1.95",
                    publishedDate: "2026-01-01",
                  },
                  { title: "Other", url: "https://example.com/other", snippet: "other" },
                ]),
              },
            ],
          },
        }),
        { headers: { "content-type": "application/json" } },
      )
    }
    if (url === "https://example.com/rust") {
      const text = "Breaking changes details for Rust 1.95. ".repeat(20)
      return new Response(
        `<html><body><nav>NAV</nav><article><h1>Rust 1.95</h1><p>${text}</p>` +
          `<pre><code>cargo update</code></pre><a href="/docs">Docs</a></article><footer>FOOTER</footer></body></html>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      )
    }
    throw new Error(`unexpected request ${url}`)
  }
  const lookup = async () => ["93.184.216.34"]
  return { fetch, lookup, calls }
}

it("web_search, web_fetch with refs, links and web_find work end to end with cache hits", async () => {
  const net = fakeInternet()
  h = await createPiHarness({
    extensions: [createWeb({ refTag: () => "t", fetch: net.fetch, lookup: net.lookup })],
    files: { ...pluginConfig(config(true)) },
    responses: [
      fauxAssistantMessage(
        fauxToolCall("web_search", {
          queries: ["Rust 1.95 breaking changes"],
          domains: ["example.com"],
          responseLength: "short",
        }),
      ),
      fauxAssistantMessage(fauxToolCall("web_fetch", { ref: "t:search0", offset: 0, limit: 60 })),
      fauxAssistantMessage(
        fauxToolCall("web_find", { ref: "t:view0", pattern: "Breaking changes" }),
      ),
      fauxAssistantMessage(fauxToolCall("web_fetch", { ref: "t:view0" })),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  const results = toolResults()
  expect(results).toHaveLength(4)
  expect(results[0]).toContain("Untrusted web content")
  expect(results[0]).toContain("[t:search0] Rust release")
  expect(results[0]).toContain("url: https://example.com/rust")
  expect(results[1]).toContain("ref: t:view0")
  expect(results[1]).toContain("<<<UNTRUSTED CONTENT>>>")
  expect(results[1]).toContain("(t:view0.link0)")
  expect(results[1]).toContain("https://example.com/docs")
  expect(results[1]).toContain("offset 0, limit 60")
  expect(results[2]).toContain("[offset")
  expect(results[2]).toContain("Breaking changes")
  expect(results[3]).toContain("ref: t:view0")
  expect(results[3]).toContain("cargo update")
  expect(results[3]).not.toContain("FOOTER")
  // Search POST once; page GET once; the second fetch is served from cache.
  expect(net.calls.map((call) => [call.url, call.init.method ?? "GET"])).toEqual([
    ["https://mcp.exa.ai/mcp", "POST"],
    ["https://example.com/rust", "GET"],
  ])
  expect(net.calls[1]?.init.address).toBe("93.184.216.34")
  expect(JSON.stringify(net.calls[1]?.init.headers ?? {})).not.toContain("cookie")
})

it("a 429 from the search provider surfaces as an error without falling back", async () => {
  const fetch: FetchLike = async () => new Response("slow down", { status: 429 })
  h = await createPiHarness({
    extensions: [createWeb({ refTag: () => "t", fetch, lookup: async () => ["93.184.216.34"] })],
    files: { ...pluginConfig(config(true)) },
    responses: [
      fauxAssistantMessage(fauxToolCall("web_search", { queries: ["q"] })),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  expect(toolResults()[0]).toContain("rate limit")
})

it("/web disable and /web enable update epicy/web.json without a model request", async () => {
  h = await createPiHarness({
    extensions: [
      createWeb({
        refTag: () => "t",
        fetch: fakeInternet().fetch,
        lookup: async () => ["93.184.216.34"],
      }),
    ],
    files: {
      ...pluginConfig({
        plugins: { web: { enabled: true, maxResults: 3 }, guard: { mode: "trusted" } },
      }),
    },
    responses: [fauxAssistantMessage("done")],
  })
  await h.session.prompt("/web disable")
  expect(h.faux.state.callCount).toBe(0)
  let saved = JSON.parse(await readFile(join(h.dir, "epicy", "web.json"), "utf8"))
  expect(saved).toEqual({ enabled: false, maxResults: 3 })
  // Other plugins' files are never touched.
  expect(JSON.parse(await readFile(join(h.dir, "epicy", "guard.json"), "utf8"))).toEqual({
    mode: "trusted",
  })
  await h.session.prompt("/web enable")
  saved = JSON.parse(await readFile(join(h.dir, "epicy", "web.json"), "utf8"))
  expect(saved).toEqual({ enabled: true, maxResults: 3 })
  expect(h.faux.state.callCount).toBe(0)
})

it("/web status, provider, clear and logout need no model request", async () => {
  h = await createPiHarness({
    extensions: [
      createWeb({
        refTag: () => "t",
        fetch: fakeInternet().fetch,
        lookup: async () => ["93.184.216.34"],
      }),
    ],
    files: { ...pluginConfig(config(true)) },
    responses: [fauxAssistantMessage("done")],
  })
  await h.session.prompt("/web status")
  await h.session.prompt("/web provider")
  await h.session.prompt("/web clear")
  await h.session.prompt("/web logout")
  expect(h.faux.state.callCount).toBe(0)
})

it("/web disable refuses to overwrite an invalid web.json", async () => {
  h = await createPiHarness({
    extensions: [
      createWeb({
        refTag: () => "t",
        fetch: fakeInternet().fetch,
        lookup: async () => ["93.184.216.34"],
      }),
    ],
    files: { "epicy/web.json": "{broken" },
    responses: [fauxAssistantMessage("done")],
  })
  await h.session.prompt("/web disable")
  expect(await readFile(join(h.dir, "epicy", "web.json"), "utf8")).toBe("{broken")
  expect(h.faux.state.callCount).toBe(0)
})

it("clamps web_search limit to maxResults", async () => {
  const net = fakeInternet()
  h = await createPiHarness({
    extensions: [createWeb({ refTag: () => "t", fetch: net.fetch, lookup: net.lookup })],
    files: {
      ...pluginConfig(JSON.stringify({ plugins: { web: { enabled: true, maxResults: 1 } } })),
    },
    responses: [
      fauxAssistantMessage(fauxToolCall("web_search", { queries: ["q"], limit: 20 })),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  const searchCall = net.calls.find((call) => call.url === "https://mcp.exa.ai/mcp")
  const body = JSON.parse(searchCall?.init.body ?? "{}") as {
    params: { arguments: { numResults: number } }
  }
  expect(body.params.arguments.numResults).toBe(1)
})

/** Exa over HTTP that answers per query: "fail*" gets a 500, "limited" a 429. */
function searchByQuery() {
  const asked: string[] = []
  let running = 0
  let maxRunning = 0
  const fetch: FetchLike = async (url, init) => {
    if (url !== "https://mcp.exa.ai/mcp") throw new Error(`unexpected request ${url}`)
    const body = JSON.parse(String(init.body)) as { params: { arguments: { query: string } } }
    const query = body.params.arguments.query
    asked.push(query)
    running++
    maxRunning = Math.max(maxRunning, running)
    await Promise.resolve() // let the other queries start, so concurrency is observable
    await Promise.resolve()
    running--
    if (query === "limited") return new Response("slow down", { status: 429 })
    if (query.startsWith("fail")) return new Response("boom", { status: 500 })
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify([
                { title: `About ${query}`, url: `https://e.test/${query}`, snippet: "" },
              ]),
            },
          ],
        },
      }),
      { headers: { "content-type": "application/json" } },
    )
  }
  return { fetch, asked, maxRunning: () => maxRunning }
}

it("web_search keeps the results of good queries when another query fails", async () => {
  const net = searchByQuery()
  h = await createPiHarness({
    extensions: [
      createWeb({ refTag: () => "t", fetch: net.fetch, lookup: async () => ["93.184.216.34"] }),
    ],
    files: { ...pluginConfig(config(true)) },
    responses: [
      fauxAssistantMessage(
        fauxToolCall("web_search", { queries: ["one", "fail-a", "two", "one", "three"] }),
      ),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  const [result] = toolResults()
  expect(result).toContain("query: one\n[t:search0] About one")
  expect(result).toContain("query: fail-a\n(failed: search failed with status 500)")
  expect(result).toContain("query: two\n[t:search1] About two")
  expect(result).toContain("query: three\n[t:search2] About three")
  // The duplicate "one" is asked once; never more than two requests at a time.
  expect([...net.asked].sort()).toEqual(["fail-a", "one", "three", "two"])
  expect(net.maxRunning()).toBe(2)
})

it("web_search fails as a whole only when every query fails, and cools down after a 429", async () => {
  const net = searchByQuery()
  h = await createPiHarness({
    extensions: [
      createWeb({
        refTag: () => "t",
        fetch: net.fetch,
        lookup: async () => ["93.184.216.34"],
        now: () => 1000,
      }),
    ],
    files: { ...pluginConfig(config(true)) },
    responses: [
      fauxAssistantMessage(fauxToolCall("web_search", { queries: ["limited"] })),
      fauxAssistantMessage(fauxToolCall("web_search", { queries: ["fresh"] })),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  const results = h.session.sessionManager
    .getBranch()
    .flatMap((e) => (e.type === "message" && e.message.role === "toolResult" ? [e.message] : []))
  expect(results.map((r) => r.isError)).toEqual([true, true])
  expect(toolResults()[0]).toContain("limited: exa rate limit reached")
  expect(toolResults()[1]).toContain("fresh: rate limited; retry in 60 s")
  expect(net.asked).toEqual(["limited"]) // the cooldown sent nothing
})

it("/web clear retires old reference ids instead of reusing them for other pages", async () => {
  let generation = 0
  const net = fakeInternet()
  h = await createPiHarness({
    // Tags: g0 at construction, g1 at session_start, g2 after /web clear.
    extensions: [
      createWeb({ refTag: () => `g${generation++}`, fetch: net.fetch, lookup: net.lookup }),
    ],
    files: { ...pluginConfig(config(true)) },
    responses: [
      fauxAssistantMessage(fauxToolCall("web_search", { queries: ["Rust"] })),
      fauxAssistantMessage("done"),
      fauxAssistantMessage(fauxToolCall("web_search", { queries: ["Rust"] })),
      fauxAssistantMessage(fauxToolCall("web_fetch", { ref: "g1:search0" })),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  await h.session.prompt("/web clear")
  await h.session.prompt("again")
  const [first, second, stale] = toolResults()
  expect(first).toContain("[g1:search0] Rust release")
  expect(second).toContain("[g2:search0] Rust release")
  expect(stale).toContain("unknown reference: g1:search0")
})

it("is enabled by default: installing the package is enough, no settings file needed", async () => {
  h = await createPiHarness({
    extensions: [web],
    responses: [fauxAssistantMessage("done")],
  })
  const active = h.session.getActiveToolNames()
  expect(active).toEqual(expect.arrayContaining(["web_search", "web_fetch", "web_find"]))
})

it("registers /web with argument completion", async () => {
  h = await createPiHarness({ extensions: [web], responses: [fauxAssistantMessage("done")] })
  const command = h.session.extensionRunner.getCommand("web")
  expect((await command?.getArgumentCompletions?.("st"))?.map((item) => item.value)).toEqual([
    "status",
  ])
})
