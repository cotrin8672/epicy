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
    extensions: [createWeb({ fetch: net.fetch, lookup: net.lookup })],
    files: { ...pluginConfig(config(true)) },
    responses: [
      fauxAssistantMessage(
        fauxToolCall("web_search", {
          queries: ["Rust 1.95 breaking changes"],
          domains: ["example.com"],
          responseLength: "short",
        }),
      ),
      fauxAssistantMessage(fauxToolCall("web_fetch", { ref: "search0", offset: 0, limit: 60 })),
      fauxAssistantMessage(fauxToolCall("web_find", { ref: "view0", pattern: "Breaking changes" })),
      fauxAssistantMessage(fauxToolCall("web_fetch", { ref: "view0" })),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  const results = toolResults()
  expect(results).toHaveLength(4)
  expect(results[0]).toContain("Untrusted web content")
  expect(results[0]).toContain("[search0] Rust release")
  expect(results[0]).toContain("url: https://example.com/rust")
  expect(results[1]).toContain("ref: view0")
  expect(results[1]).toContain("<<<UNTRUSTED CONTENT>>>")
  expect(results[1]).toContain("(view0.link0)")
  expect(results[1]).toContain("https://example.com/docs")
  expect(results[1]).toContain("offset 0, limit 60")
  expect(results[2]).toContain("[offset")
  expect(results[2]).toContain("Breaking changes")
  expect(results[3]).toContain("ref: view0")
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
    extensions: [createWeb({ fetch, lookup: async () => ["93.184.216.34"] })],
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
    extensions: [createWeb({ fetch: fakeInternet().fetch, lookup: async () => ["93.184.216.34"] })],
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
    extensions: [createWeb({ fetch: fakeInternet().fetch, lookup: async () => ["93.184.216.34"] })],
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
    extensions: [createWeb({ fetch: fakeInternet().fetch, lookup: async () => ["93.184.216.34"] })],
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
    extensions: [createWeb({ fetch: net.fetch, lookup: net.lookup })],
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

it("enforces Guard's restricted fetchHosts on redirects", async () => {
  const calls: string[] = []
  const fetch: FetchLike = async (url) => {
    calls.push(url)
    if (url === "https://example.com/start") {
      return new Response(null, { status: 302, headers: { location: "https://evil.test/" } })
    }
    return new Response("<p>should not reach</p>", { headers: { "content-type": "text/html" } })
  }
  h = await createPiHarness({
    extensions: [createWeb({ fetch, lookup: async () => ["93.184.216.34"] })],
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
  expect(toolResults()[0]).toContain("not in the configured fetch hosts")
  expect(calls).toEqual(["https://example.com/start"])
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
