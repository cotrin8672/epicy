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
const config = (enabled: boolean) =>
  JSON.stringify({ plugins: { search: { enabled, limit: 50, perFile: 5 } } })

async function runSearch(
  args: Record<string, string | number | boolean>,
  files: Record<string, string>,
) {
  h = await createPiHarness({
    extensions: [search],
    files: { ...files, ...pluginConfig(config(true)) },
    responses: [fauxAssistantMessage(fauxToolCall("grep", args)), fauxAssistantMessage("done")],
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

it("leaves Pi's own grep untouched when disabled", async () => {
  h = await createPiHarness({
    extensions: [search],
    files: { ...pluginConfig(config(false)) },
    responses: [fauxAssistantMessage("done")],
  })
  const grep = h.session.getAllTools().find((tool) => tool.name === "grep")
  expect(grep?.description).not.toContain("spread across files")
  expect(h.session.getActiveToolNames()).not.toContain("grep")
})

it("replaces grep by default (no settings file needed)", async () => {
  h = await createPiHarness({
    extensions: [search],
    files: { "a.txt": "needle\n" },
    responses: [
      fauxAssistantMessage(fauxToolCall("grep", { pattern: "needle" })),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  expect(h.session.getActiveToolNames()).toContain("grep")
  expect(JSON.stringify(h.contexts[1])).toContain("1 match in 1 file")
})

it("accepts Pi's grep parameters: ignoreCase, literal, glob, context, limit", async () => {
  const files = {
    "src/a.ts": "one\nHello (world)\nthree\n",
    "src/b.md": "hello (world)\n",
  }
  const result = await runSearch(
    { pattern: "hello (world)", literal: true, ignoreCase: true, glob: "*.ts", context: 1 },
    files,
  )
  expect(result.text).toBe(
    ["1 match in 1 file", "src/a.ts", "  1- one", "  2: Hello (world)", "  3- three"].join("\n"),
  )
  await h.dispose()
  const limited = await runSearch(
    { pattern: "needle", limit: 1 },
    {
      "a.txt": "needle\n",
      "b.txt": "needle\n",
    },
  )
  expect(limited.text.split("\n")[0]).toBe("1 match in 1 of 2 files (truncated)")
})

it("searches a single file path and a subdirectory relative to it", async () => {
  const files = { "src/a.ts": "needle\n", "src/deep/b.ts": "needle\n", "other.ts": "needle\n" }
  expect((await runSearch({ pattern: "needle", path: "src/a.ts" }, files)).text).toBe(
    ["1 match in 1 file", "a.ts", "  1: needle"].join("\n"),
  )
  await h.dispose()
  const dir = await runSearch({ pattern: "needle", path: "src", glob: "deep/*.ts" }, files)
  expect(dir.text).toBe(["1 match in 1 file", "deep/b.ts", "  1: needle"].join("\n"))
  await h.dispose()
  expect(await runSearch({ pattern: "needle", path: "missing" }, files)).toMatchObject({
    isError: true,
    text: expect.stringContaining("Path not found"),
  })
})

it("searches hidden files but never .git or secrets", async () => {
  const result = await runSearch(
    { pattern: "needle", glob: "**" },
    {
      ".github/ci.yml": "needle\n",
      ".git/config": "needle\n",
      ".env": "needle=secret\n",
      ".env.local": "needle=secret\n",
      "keys/server.key": "needle\n",
      "ok.txt": "needle\n",
    },
  )
  expect(
    result.text
      .split("\n")
      .slice(1)
      .filter((line) => !line.startsWith("  ")),
  ).toEqual([".github/ci.yml", "ok.txt"])
  expect(result.text).not.toContain("secret")
})

it("is also what Guard sees: a read of .env through grep's path argument is still asked/denied", async () => {
  // Guard treats grep as filesystem.read, so naming .env as the path is its job (see guard tests);
  // here we only check the tool does not search it through a directory walk.
  const result = await runSearch({ pattern: "needle" }, { ".env": "needle\n" })
  expect(result.text).toBe("No matches.")
})
