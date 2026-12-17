import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/compat"
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { type Events, scopeFrom } from "@internal/contracts"
import { createPiHarness, type PiHarness } from "@internal/testing"
import { afterEach, expect, it } from "vitest"
import meter from "../src/index.ts"

let h: PiHarness
afterEach(async () => {
  expect(h.errors).toEqual([])
  await h.dispose()
})

const meters = () =>
  h.session.sessionManager
    .getBranch()
    .filter((e) => e.type === "custom_message" && e.customType === "harness.meter.v1")

const twoTurns = [
  fauxAssistantMessage(fauxToolCall("ls", { path: "." })),
  fauxAssistantMessage("done"),
]

it("adds exactly one hidden meter for five parallel tool calls, seen by the next request", async () => {
  const reads = Array.from({ length: 5 }, (_, i) =>
    fauxToolCall("read", { path: "a.txt" }, { id: `r${i}` }),
  )
  h = await createPiHarness({
    extensions: [meter],
    files: { "a.txt": "x" },
    responses: [fauxAssistantMessage(reads), fauxAssistantMessage("done")],
  })
  await h.session.prompt("go")

  expect(meters()).toHaveLength(1)
  expect(meters()[0]).toMatchObject({
    display: false,
    content: expect.stringMatching(/turn 1 \| elapsed/),
  })
  expect(JSON.stringify(h.contexts[1])).toContain("turn 1 | elapsed")
})

it("adds nothing and makes no extra request after a final answer", async () => {
  h = await createPiHarness({ extensions: [meter], responses: [fauxAssistantMessage("done")] })
  await h.session.prompt("go")

  expect(meters()).toHaveLength(0)
  expect(h.faux.state.callCount).toBe(1)
})

it("omits jobs when no shell plugin reports them", async () => {
  h = await createPiHarness({ extensions: [meter], responses: twoTurns })
  await h.session.prompt("go")

  expect(meters()[0]).toMatchObject({ content: expect.not.stringContaining("jobs") })
})

it("shows the job count reported on pi.events, ignoring stale events", async () => {
  const shell = (pi: ExtensionAPI) => {
    pi.on("session_start", (_e, ctx) => {
      const emit = (seq: number, running: number) =>
        pi.events.emit("harness.v1.jobs", {
          ...scopeFrom(ctx),
          seq,
          running,
        } satisfies Events["harness.v1.jobs"])
      emit(2, 3)
      emit(1, 9) // older seq: must be ignored
    })
  }
  h = await createPiHarness({ extensions: [meter, shell], responses: twoTurns })
  await h.session.prompt("go")

  expect(meters()[0]).toMatchObject({ content: expect.stringContaining("jobs 3]") })
})

it("shows the context estimate against the model's window", async () => {
  h = await createPiHarness({ extensions: [meter], responses: twoTurns })
  await h.session.prompt("go")
  const window = h.faux.getModel().contextWindow
  const [entry] = meters()
  const content =
    entry?.type === "custom_message" && typeof entry.content === "string" ? entry.content : ""
  expect(content.startsWith("[ctx ~")).toBe(true)
  expect(content).toContain(`/${Math.round(window / 1000)}k | turn 1 |`)
})
