import { mkdtemp, rm, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/compat"
import { createPiHarness, type PiHarness, pluginConfig } from "@internal/testing"
import { afterEach, expect, it } from "vitest"
import guard from "../src/index.ts"

let h: PiHarness
afterEach(async () => {
  expect(h.errors).toEqual([])
  await h.dispose()
})

// The harness uses its temp dir as the Pi agent dir, so this is the user-level epicy/<plugin>.json files.
const config = (mode: string) =>
  JSON.stringify({ plugins: { guard: { enabled: true, mode, nonInteractive: "denyOnAsk" } } })

const toolResults = () =>
  h.session.sessionManager
    .getBranch()
    .flatMap((e) => (e.type === "message" && e.message.role === "toolResult" ? [e.message] : []))

it("restricted: blocks a write to .env before it happens, allows a read inside cwd", async () => {
  h = await createPiHarness({
    extensions: [guard],
    files: { "a.txt": "hello", ...pluginConfig(config("restricted")) },
    responses: [
      fauxAssistantMessage(fauxToolCall("read", { path: "a.txt" })),
      fauxAssistantMessage(fauxToolCall("write", { path: ".env", content: "TOKEN=1" })),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")

  expect(toolResults()).toMatchObject([
    { toolName: "read", isError: false },
    {
      toolName: "write",
      isError: true,
      content: [{ type: "text", text: expect.stringContaining("pi-guard: sensitive path") }],
    },
  ])
  expect(existsSync(join(h.dir, ".env"))).toBe(false)
})

it("trusted without a UI: an ask becomes a deny (destructive bash never runs)", async () => {
  h = await createPiHarness({
    extensions: [guard],
    files: { "keep/me.txt": "x", ...pluginConfig(config("trusted")) },
    responses: [
      fauxAssistantMessage(fauxToolCall("bash", { command: "rm -rf keep" })),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")

  expect(toolResults()).toMatchObject([{ toolName: "bash", isError: true }])
  expect(existsSync(join(h.dir, "keep", "me.txt"))).toBe(true)
})

it("an invalid guard config fails closed: every tool call is denied", async () => {
  h = await createPiHarness({
    extensions: [guard],
    files: {
      "a.txt": "hello",
      ...pluginConfig(JSON.stringify({ plugins: { guard: { mode: "paranoid" } } })),
    },
    responses: [
      fauxAssistantMessage(fauxToolCall("read", { path: "a.txt" })),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  expect(toolResults()).toMatchObject([
    {
      toolName: "read",
      isError: true,
      content: [{ text: expect.stringContaining("invalid epicy/guard.json") }],
    },
  ])
})

it("restricted: `@.env` is treated as .env (Pi strips the @)", async () => {
  h = await createPiHarness({
    extensions: [guard],
    files: { ".env": "TOKEN=1", ...pluginConfig(config("restricted")) },
    responses: [
      fauxAssistantMessage(fauxToolCall("read", { path: "@.env" })),
      fauxAssistantMessage("done"),
    ],
  })
  await h.session.prompt("go")
  expect(toolResults()).toMatchObject([{ toolName: "read", isError: true }])
  expect(JSON.stringify(h.contexts[1])).not.toContain("TOKEN=1")
})

it("/hguard shows the effective settings without a model request", async () => {
  h = await createPiHarness({
    extensions: [guard],
    files: {
      ...pluginConfig(
        JSON.stringify({
          plugins: {
            guard: {
              enabled: true,
              mode: "trusted",
              nonInteractive: "denyOnAsk",
              roots: ["extra"],
              allowTools: ["mcp__x"],
              web: { searchHosts: ["exa"], fetchHosts: ["example.com"] },
            },
          },
        }),
      ),
    },
    responses: [fauxAssistantMessage("done")],
  })
  await h.session.prompt("/hguard")
  expect(h.faux.state.callCount).toBe(0)
  expect(h.errors).toEqual([])
})

it.runIf(process.platform === "win32")(
  "Windows: junction escape and case-folded .ENV are denied in restricted mode",
  async () => {
    const outside = await mkdtemp(join(tmpdir(), "epicy-outside-"))
    try {
      await writeExport(outside)
      h = await createPiHarness({
        extensions: [guard],
        files: { ".env": "TOKEN=1", ...pluginConfig(config("restricted")) },
        responses: [
          fauxAssistantMessage(fauxToolCall("read", { path: ".ENV" })),
          fauxAssistantMessage(fauxToolCall("read", { path: "escape/secret.txt" })),
          fauxAssistantMessage("done"),
        ],
      })
      await symlink(outside, join(h.dir, "escape"), "junction")
      await h.session.prompt("go")
      expect(toolResults()).toMatchObject([
        { toolName: "read", isError: true },
        { toolName: "read", isError: true },
      ])
      expect(JSON.stringify(h.contexts)).not.toContain("OUTSIDE-SECRET")
    } finally {
      await rm(outside, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    }
  },
)

async function writeExport(dir: string) {
  const { writeFile } = await import("node:fs/promises")
  await writeFile(join(dir, "secret.txt"), "OUTSIDE-SECRET")
}
