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
