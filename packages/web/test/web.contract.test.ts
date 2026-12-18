import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/compat"
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { createPiHarness, type PiHarness } from "@internal/testing"
import { Type } from "typebox"
import { afterEach, expect, it } from "vitest"
import web from "../src/index.ts"

let h: PiHarness
afterEach(async () => {
  expect(h.errors).toEqual([])
  await h.dispose()
})

// The harness temp dir is also the Pi agent dir, so this is the user-level harness.json.
const config = (enabled: boolean) => JSON.stringify({ plugins: { web: { enabled } } })

it.each([
  [false, false],
  [true, true],
])("enabled=%s registers web_fetch: %s", async (enabled, registered) => {
  h = await createPiHarness({
    extensions: [web],
    files: { "harness.json": config(enabled) },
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
    files: { "harness.json": config(true) },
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
    files: { "harness.json": config(true) },
    responses: [
      fauxAssistantMessage(fauxToolCall("web_fetch", { url: "https://127.0.0.1/" })),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  expect(JSON.stringify(h.contexts[1])).toContain("address 127.0.0.1 for 127.0.0.1 is not allowed")
})
