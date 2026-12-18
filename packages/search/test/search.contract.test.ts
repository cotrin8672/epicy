import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/compat"
import { createPiHarness, type PiHarness, pluginConfig } from "@internal/testing"
import { afterEach, expect, it } from "vitest"
import search from "../src/index.ts"

let h: PiHarness
afterEach(async () => {
  expect(h.errors).toEqual([])
  await h.dispose()
})

// The harness temp dir is also the Pi agent dir, so this is the user-level epicy/<plugin>.json files.
const config = (expose: string) =>
  JSON.stringify({ plugins: { search: { enabled: true, expose, limit: 50, perFile: 5 } } })

async function runSearch(args: Record<string, string>, files: Record<string, string>) {
  h = await createPiHarness({
    extensions: [search],
    files: { ...files, ...pluginConfig(config("direct")) },
    responses: [fauxAssistantMessage(fauxToolCall("search", args)), fauxAssistantMessage("done")],
  })
  await h.session.prompt("go")
  const [result] = h.session.sessionManager
    .getBranch()
    .flatMap((e) => (e.type === "message" && e.message.role === "toolResult" ? [e.message] : []))
  const text = result?.content.map((part) => (part.type === "text" ? part.text : "")).join("") ?? ""
  return { text, isError: result?.isError }
}

it("shows a quiet file next to a busy one", async () => {
  const busy = Array.from({ length: 100 }, (_, i) => `needle ${i + 1}`).join("\n")
  const result = await runSearch(
    { pattern: "needle" },
    { "busy.txt": busy, "quiet.txt": "only needle here\n" },
  )
  expect(result).toMatchObject({
    isError: false,
    text: expect.stringContaining("only needle here"),
  })
  expect(result.text.split("\n")[0]).toBe("6 matches in 2 files (more may exist)")
})

it.each([
  ["-foo", { "a.txt": "keep -foo here\n" }, "keep -foo here"],
  ["日本語", { "ja.txt": "これは日本語のテストです\n" }, "これは日本語のテストです"],
])("finds %s", async (pattern, files, expected) => {
  expect(await runSearch({ pattern }, files)).toMatchObject({
    isError: false,
    text: expect.stringContaining(expected),
  })
})

it("keeps no-match and a broken regex apart", async () => {
  expect(await runSearch({ pattern: "nowhere" }, { "a.txt": "x\n" })).toEqual({
    isError: false,
    text: "No matches.",
  })
  await h.dispose()
  expect(await runSearch({ pattern: "(" }, { "a.txt": "x\n" })).toMatchObject({
    isError: true,
    text: expect.stringContaining("regex parse error"),
  })
})

it("is not registered while expose is off", async () => {
  h = await createPiHarness({
    extensions: [search],
    files: { ...pluginConfig(config("off")) },
    responses: [fauxAssistantMessage("done")],
  })
  await h.session.prompt("go")
  expect(h.session.getActiveToolNames()).toContain("read")
  expect(h.session.getActiveToolNames()).not.toContain("search")
})

it("exposes the search tool by default when rg is installed", async () => {
  h = await createPiHarness({ extensions: [search], responses: [fauxAssistantMessage("done")] })
  await h.session.prompt("go")
  expect(h.session.getActiveToolNames()).toContain("search")
})
