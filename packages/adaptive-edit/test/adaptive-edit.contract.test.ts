import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/compat"
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { createPiHarness, type PiHarness, pluginConfig } from "@internal/testing"
import { afterEach, expect, it } from "vitest"
import adaptiveEdit from "../src/index.ts"

let h: PiHarness
afterEach(async () => {
  expect(h.errors).toEqual([])
  await h.dispose()
})

// The harness temp dir is also the Pi agent dir, so this is the user-level epicy/<plugin>.json files.
const config = JSON.stringify({ plugins: { "adaptive-edit": { format: "replace" } } })
const read = fauxAssistantMessage(fauxToolCall("read", { path: "note.txt" }))
const edit = fauxAssistantMessage(
  fauxToolCall("edit", { path: "note.txt", old_string: "beta", new_string: "gamma" }),
)
const done = fauxAssistantMessage("done")

const results = () =>
  h.session.sessionManager
    .getBranch()
    .flatMap((e) => (e.type === "message" && e.message.role === "toolResult" ? [e.message] : []))
    .map((m) => ({
      tool: m.toolName,
      isError: m.isError,
      text: m.content.map((c) => (c.type === "text" ? c.text : "")).join(""),
    }))
const note = () => readFileSync(join(h.dir, "note.txt"), "utf8")

it("read then edit: applied, CRLF kept", async () => {
  h = await createPiHarness({
    extensions: [adaptiveEdit],
    files: { ...pluginConfig(config), "note.txt": "alpha\r\nbeta\r\n" },
    responses: [read, edit, done],
  })
  await h.session.prompt("go")
  expect(results().at(-1)).toMatchObject({ tool: "edit", isError: false })
  expect(note()).toBe("alpha\r\ngamma\r\n")
})

it("read, external change, edit: refused as stale and the file is untouched", async () => {
  const events: unknown[] = []
  const listener = (pi: ExtensionAPI) => void pi.events.on("harness.v1.edit", (e) => events.push(e))
  h = await createPiHarness({
    extensions: [adaptiveEdit, listener],
    files: { ...pluginConfig(config), "note.txt": "alpha\nbeta\n" },
    responses: [
      read,
      () => {
        // Another editor changes the file after the read; "beta" still occurs once, so only the
        // version check can refuse the edit.
        writeFileSync(join(h.dir, "note.txt"), "alpha\nBETA beta\n")
        return edit
      },
      done,
    ],
  })
  await h.session.prompt("go")
  expect(results().at(-1)).toMatchObject({
    tool: "edit",
    isError: true,
    text: expect.stringContaining("stale"),
  })
  expect(note()).toBe("alpha\nBETA beta\n")
  expect(events.at(-1)).toMatchObject({ format: "replace", result: "stale" })
})

it("write over an existing file that was never read is refused", async () => {
  h = await createPiHarness({
    extensions: [adaptiveEdit],
    files: { ...pluginConfig(config), "note.txt": "keep\n" },
    responses: [
      fauxAssistantMessage(fauxToolCall("write", { path: "note.txt", content: "lost\n" })),
      done,
    ],
  })
  await h.session.prompt("go")
  expect(results()).toMatchObject([{ tool: "write", isError: true }])
  expect(note()).toBe("keep\n")
})

it("native leaves Pi's own edit tool in place", async () => {
  h = await createPiHarness({
    extensions: [adaptiveEdit],
    files: {
      ...pluginConfig({ plugins: { "adaptive-edit": { format: "native" } } }),
      "note.txt": "alpha\nbeta\n",
    },
    responses: [edit, done],
  })
  await h.session.prompt("go")
  // Pi's built-in edit has no old_string parameter, so the flat call fails validation.
  expect(results()).toMatchObject([{ tool: "edit", isError: true }])
  expect(note()).toBe("alpha\nbeta\n")
})

it("a full overwrite after a full read keeps the file's BOM and CRLF", async () => {
  h = await createPiHarness({
    extensions: [adaptiveEdit],
    files: { ...pluginConfig(config), "note.txt": "\uFEFFalpha\r\nbeta\r\n" },
    responses: [
      read,
      fauxAssistantMessage(fauxToolCall("write", { path: "note.txt", content: "one\ntwo\n" })),
      done,
    ],
  })
  await h.session.prompt("go")
  expect(results().at(-1)).toMatchObject({ tool: "write", isError: false })
  expect([...readFileSync(join(h.dir, "note.txt"))]).toEqual([
    ...Buffer.from("\uFEFFone\r\ntwo\r\n", "utf8"),
  ])
})

it("a partial read allows an edit but not a full overwrite", async () => {
  h = await createPiHarness({
    extensions: [adaptiveEdit],
    files: { ...pluginConfig(config), "note.txt": "alpha\nbeta\n" },
    responses: [
      fauxAssistantMessage(fauxToolCall("read", { path: "note.txt", offset: 1, limit: 1 })),
      fauxAssistantMessage(fauxToolCall("write", { path: "note.txt", content: "lost\n" })),
      edit,
      done,
    ],
  })
  await h.session.prompt("go")
  expect(results().slice(1)).toMatchObject([
    { tool: "write", isError: true, text: expect.stringContaining("read all of") },
    { tool: "edit", isError: false },
  ])
  expect(note()).toBe("alpha\ngamma\n")
})

it("a change while the read runs leaves no version, so the next edit asks to read again", async () => {
  // Loaded after adaptive-edit: rewrites the file after its pre-read hash, before the read runs.
  const racingEditor = (pi: ExtensionAPI) =>
    pi.on("tool_call", (event) => {
      if (event.toolName === "read") writeFileSync(join(h.dir, "note.txt"), "alpha\nbeta changed\n")
    })
  h = await createPiHarness({
    extensions: [adaptiveEdit, racingEditor],
    files: { ...pluginConfig(config), "note.txt": "alpha\nbeta\n" },
    responses: [read, edit, done],
  })
  await h.session.prompt("go")
  expect(results().at(-1)).toMatchObject({
    tool: "edit",
    isError: true,
    text: expect.stringContaining("stale"),
  })
  expect(note()).toBe("alpha\nbeta changed\n")
})
