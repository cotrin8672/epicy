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
    limit: 2,
    profiles: { "p/model": { limit: 4 }, "p/*": { limit: 99 } },
  }
  const project = { limit: 3 }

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

  it("applies project profiles after user profiles", async () => {
    const withProfile = { profiles: { "p/model": { limit: 7 } } }
    expect(
      resolveConfig("example", schema, defaults, [user, withProfile], "p/model").config,
    ).toEqual({
      enabled: true,
      limit: 7,
    })
  })

  it("uses defaults without any file", async () => {
    expect(resolveConfig("example", schema, defaults, [])).toEqual({
      config: defaults,
      diagnostics: [],
    })
  })

  it("reports unknown keys, also inside a profile, and disables the plugin", async () => {
    const result = resolveConfig("example", schema, defaults, [{ typo: 1 }])
    expect(result.config).toBeUndefined()
    expect(result.diagnostics).toContain('epicy/example.json: unknown key "typo"')
    const inProfile = resolveConfig(
      "example",
      schema,
      defaults,
      [{ profiles: { "p/model": { typo: 1 } } }],
      "p/model",
    )
    expect(inProfile.config).toBeUndefined()
  })

  it("disables the plugin for a malformed file or profiles", async () => {
    expect(resolveConfig("example", schema, defaults, [null]).config).toBeUndefined()
    expect(resolveConfig("example", schema, defaults, [[]]).config).toBeUndefined()
    expect(
      resolveConfig("example", schema, defaults, [{ profiles: 3 }], "p/model").config,
    ).toBeUndefined()
    expect(resolveConfig("example", schema, defaults, [{ limit: "x" }]).config).toBeUndefined()
  })
})
