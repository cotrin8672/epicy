import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/compat"
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent"
import {
  comparableContexts,
  createPiHarness,
  type PiHarness,
  pluginConfig,
} from "@internal/testing"
import { afterEach, expect, it } from "vitest"
import context from "../src/index.ts"

const harnesses: PiHarness[] = []
afterEach(async () => {
  for (const h of harnesses.splice(0)) {
    expect(h.errors).toEqual([])
    await h.dispose()
  }
})

async function run(extensions: ExtensionFactory[]) {
  const h = await createPiHarness({
    extensions,
    // Compaction on, so decide() gets past its first guard; the short session stays far from the threshold.
    settings: { compaction: { enabled: true } },
    files: { "note.txt": "alpha\nbeta\n" },
    responses: [
      fauxAssistantMessage(fauxToolCall("read", { path: "note.txt" }, { id: "r1" })),
      fauxAssistantMessage("done"),
    ],
  })
  harnesses.push(h)
  await h.session.prompt("go")
  return h
}

const records = (h: PiHarness) =>
  h.session.sessionManager
    .getBranch()
    .filter((e) => e.type === "custom" && e.customType === "harness.context.v1")

it("shadow mode records a decision per turn but sends the model exactly the same input", async () => {
  const plain = await run([])
  const shadow = await run([context])

  expect(comparableContexts(shadow)).toEqual(comparableContexts(plain))
  expect(records(plain)).toHaveLength(0)
  expect(records(shadow)).toHaveLength(2)
  expect(records(shadow).map((e) => e.type === "custom" && e.data)).toEqual([
    expect.objectContaining({
      verdict: "none",
      reason: "threshold is more than ~3 turns away",
      epoch: 0,
    }),
    expect.objectContaining({
      verdict: "none",
      reason: "threshold is more than ~3 turns away",
      epoch: 0,
    }),
  ])
})

it("apply mode masks old tool results in the model context only, once per epoch", async () => {
  const big = "line of text\n".repeat(4000)
  const h = await createPiHarness({
    extensions: [context],
    settings: { compaction: { enabled: true, reserveTokens: 112_000, keepRecentTokens: 0 } },
    files: {
      "big.txt": big,
      "big2.txt": big,
      ...pluginConfig(
        JSON.stringify({
          plugins: {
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
      fauxAssistantMessage(fauxToolCall("read", { path: "big.txt" }, { id: "r1" })),
      fauxAssistantMessage(fauxToolCall("read", { path: "big2.txt" }, { id: "r2" })),
      fauxAssistantMessage(fauxToolCall("ls", { path: "." }, { id: "l1" })),
      fauxAssistantMessage("done"),
    ],
  })
  harnesses.push(h)
  await h.session.prompt("go")

  const records = h.session.sessionManager
    .getBranch()
    .filter((e) => e.type === "custom" && e.customType === "harness.context.v1")
    .map((e) =>
      e.type === "custom"
        ? (e.data as { verdict: string; saved: number; mode: string })
        : undefined,
    )
  const applied = records.find((record) => record?.verdict === "candidate")
  expect(applied).toMatchObject({ verdict: "candidate", mode: "apply" })
  expect(applied?.saved).toBeGreaterThan(0)

  // The raw session message is intact; only the model-visible projection is a stub.
  const branch = h.session.sessionManager.getBranch()
  const readEntry = branch.find(
    (e) => e.type === "message" && e.message.role === "toolResult" && e.message.toolName === "read",
  )
  expect(readEntry?.type === "message" && JSON.stringify(readEntry.message)).toContain(
    "line of text",
  )

  const projection = JSON.stringify(
    h.session.sessionManager
      .buildSessionProjection()
      .messages.map((message) => ("content" in message ? message.content : undefined)),
  )
  expect(projection).toContain("[Earlier read result omitted.")
  expect(projection).not.toContain("line of text")
  const lastContext = h.contexts.at(-1) as { messages?: { content?: unknown }[] } | undefined
  const lastRequest = JSON.stringify(lastContext?.messages?.map((message) => message.content))
  expect(lastRequest).toContain("[Earlier read result omitted.")
  expect(lastRequest).not.toContain("line of text")
  // Only one context_edit was added in this epoch, and tool call/result pairing is intact.
  const edits = branch.filter((e) => e.type === "context_edit")
  expect(edits).toHaveLength(2)
  expect(
    edits.some(
      (e) =>
        e.type === "context_edit" &&
        e.targetId === (readEntry?.type === "message" ? readEntry.id : "x"),
    ),
  ).toBe(true)
})

it("/hcontext shows the last decision and mode without a model request", async () => {
  const h = await run([context])
  await h.session.prompt("/hcontext")
  expect(h.errors).toEqual([])
  expect(records(h)).toHaveLength(2)
})
