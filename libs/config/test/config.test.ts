import * as fc from "fast-check"
import { Type } from "typebox"
import { describe, expect, it } from "vitest"
import { merge, resolveConfig } from "../src/index.ts"

describe("merge", () => {
  it("merges objects recursively and replaces arrays", async () => {
    expect(merge({ n: { a: 1, b: 2 }, xs: [1, 2] }, { n: { b: 3 }, xs: [4] })).toEqual({
      n: { a: 1, b: 3 },
      xs: [4],
    })
  })

  it("keeps __proto__ as data", async () => {
    const result = merge({}, JSON.parse('{"__proto__":{"polluted":true}}')) as object
    expect(Object.getPrototypeOf(result)).toBe(Object.prototype)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  it("keeps keys of both sides and does not mutate inputs", async () => {
    await fc.assert(
      fc.property(fc.jsonValue(), fc.jsonValue(), (a, b) => {
        const left = { n: { a } }
        const right = { n: { b } }
        const before = structuredClone([left, right])
        expect(merge(left, right)).toEqual({ n: { a, b } })
        expect([left, right]).toEqual(before)
      }),
    )
  })

  it("replaces with any non-object override", async () => {
    await fc.assert(
      fc.property(
        fc.jsonValue(),
        fc.oneof(fc.array(fc.jsonValue()), fc.string(), fc.integer()),
        (a, b) => {
          expect(merge(a, b)).toEqual(b)
        },
      ),
    )
  })

  it("is idempotent", async () => {
    await fc.assert(
      fc.property(fc.jsonValue(), fc.jsonValue(), (a, b) => {
        const once = merge(a, b)
        expect(merge(once, b)).toEqual(once)
      }),
    )
  })
})

const schema = Type.Object(
  { enabled: Type.Boolean(), limit: Type.Number() },
  { additionalProperties: false },
)
const defaults = { enabled: true, limit: 1 }

describe("resolveConfig", () => {
  const user = {
    plugins: { example: { limit: 2 } },
    profiles: { "p/model": { example: { limit: 4 } }, "p/*": { example: { limit: 99 } } },
  }
  const project = { plugins: { example: { limit: 3 } } }

  it("applies defaults < user < project < exact model profile", async () => {
    expect(resolveConfig("example", schema, defaults, [user, project], "p/model")).toEqual({
      config: { enabled: true, limit: 4 },
      diagnostics: [],
    })
    expect(resolveConfig("example", schema, defaults, [user, project], "p/other").config).toEqual({
      enabled: true,
      limit: 3,
    })
  })

  it("ignores other plugins' sections", async () => {
    expect(
      resolveConfig("example", schema, defaults, [{ plugins: { other: false } }]).config,
    ).toEqual(defaults)
  })

  it("reports unknown keys and disables the plugin", async () => {
    const result = resolveConfig("example", schema, defaults, [
      { plugins: { example: { typo: 1 } } },
    ])
    expect(result.config).toBeUndefined()
    expect(result.diagnostics).toContain('plugins.example: unknown key "typo"')
  })

  it("disables the plugin for a malformed section", async () => {
    expect(
      resolveConfig("example", schema, defaults, [{ plugins: { example: null } }]).config,
    ).toBeUndefined()
  })
})
