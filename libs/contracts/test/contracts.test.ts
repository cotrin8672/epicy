import { expect, it } from "vitest"
import { sameScope, scopeFrom } from "../src/index.ts"

type Ctx = Parameters<typeof scopeFrom>[0]
const ctx = (id: string) => ({ sessionManager: { getSessionId: () => id } }) as unknown as Ctx

it("builds comparable scopes with unique event ids", () => {
  const a = scopeFrom(ctx("s1"))
  const b = scopeFrom(ctx("s1"))
  expect(a.eventId).not.toBe(b.eventId)
  expect(sameScope(a, b)).toBe(true)
})

it("treats another session or epoch as a different scope", () => {
  expect(sameScope(scopeFrom(ctx("s1")), scopeFrom(ctx("s2")))).toBe(false)
  expect(sameScope(scopeFrom(ctx("s1"), 0), scopeFrom(ctx("s1"), 1))).toBe(false)
})

it("ask returns the first synchronous answer, or undefined when nobody answers", async () => {
  const { createEventBus } = await import("@earendil-works/pi-coding-agent")
  const { ask } = await import("../src/index.ts")
  const bus = createEventBus()
  const scope = scopeFrom(ctx("s1"))
  expect(ask(bus, "harness.v1.web.resolve", { ...scope, tool: "web_fetch", ref: "r" })).toBe(
    undefined,
  )
  bus.on("harness.v1.web.resolve", (data) => {
    const query = data as { ref: string; reply: (url: string | undefined) => void }
    query.reply(`https://e.test/${query.ref}`)
    query.reply("https://second.test/") // ignored
  })
  expect(ask(bus, "harness.v1.web.resolve", { ...scope, tool: "web_fetch", ref: "r" })).toEqual({
    answer: "https://e.test/r",
  })
  // An answer that is only given later (after an await) never counts.
  let late: ((url: string | undefined) => void) | undefined
  const bus2 = createEventBus()
  bus2.on("harness.v1.web.resolve", async (data) => {
    await Promise.resolve()
    late = (data as { reply: (url: string | undefined) => void }).reply
  })
  expect(ask(bus2, "harness.v1.web.resolve", { ...scope, tool: "web_fetch", ref: "r" })).toBe(
    undefined,
  )
  await Promise.resolve()
  await Promise.resolve()
  late?.("https://late.test/")
})
