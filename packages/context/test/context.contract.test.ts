import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/compat"
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent"
import { comparableContexts, createPiHarness, type PiHarness } from "@internal/testing"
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
