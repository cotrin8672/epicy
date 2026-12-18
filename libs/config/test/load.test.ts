import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Type } from "typebox"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { loadConfig, readUserConfig, userConfigPath } from "../src/index.ts"

let agentDir = ""
let cwd = ""
beforeEach(() => {
  agentDir = mkdtempSync(join(tmpdir(), "epicy-config-"))
  cwd = mkdtempSync(join(tmpdir(), "epicy-project-"))
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir)
  mkdirSync(join(agentDir, "epicy"))
  writeFileSync(join(agentDir, "epicy", "p.json"), JSON.stringify({ level: 1 }))
  mkdirSync(join(cwd, ".pi", "epicy"), { recursive: true })
  writeFileSync(join(cwd, ".pi", "epicy", "p.json"), JSON.stringify({ level: 2 }))
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(agentDir, { recursive: true, force: true })
  rmSync(cwd, { recursive: true, force: true })
})

const schema = Type.Object({ level: Type.Number() }, { additionalProperties: false })
const ctx = (trusted: boolean) => ({ cwd, model: undefined, isProjectTrusted: () => trusted })

it("reads the project file only for trusted projects", () => {
  expect(loadConfig(ctx(false), "p", schema, { level: 0 }).config).toEqual({ level: 1 })
  expect(loadConfig(ctx(true), "p", schema, { level: 0 }).config).toEqual({ level: 2 })
})

it("userOnly ignores the project file even when trusted", () => {
  expect(loadConfig(ctx(true), "p", schema, { level: 0 }, { userOnly: true }).config).toEqual({
    level: 1,
  })
})

it("keeps each plugin's settings in its own file", () => {
  writeFileSync(join(agentDir, "epicy", "other.json"), JSON.stringify({ level: 9 }))
  expect(loadConfig(ctx(false), "p", schema, { level: 0 }).config).toEqual({ level: 1 })
  expect(readUserConfig("other")).toEqual({ level: 9 })
  expect(readUserConfig("missing")).toBeUndefined()
  expect(userConfigPath("p")).toBe(join(agentDir, "epicy", "p.json"))
})

it("uses defaults when no file exists and applies the model profile", () => {
  expect(loadConfig(ctx(false), "none", schema, { level: 0 }).config).toEqual({ level: 0 })
  writeFileSync(
    join(agentDir, "epicy", "p.json"),
    JSON.stringify({ level: 1, profiles: { "a/b": { level: 5 } } }),
  )
  const model = { provider: "a", id: "b" } as never
  expect(
    loadConfig({ cwd, model, isProjectTrusted: () => false }, "p", schema, { level: 0 }).config,
  ).toEqual({ level: 5 })
})

it("disables the plugin when its file is not valid JSON", () => {
  writeFileSync(join(agentDir, "epicy", "p.json"), "{ nope")
  expect(loadConfig(ctx(false), "p", schema, { level: 0 })).toMatchObject({
    config: undefined,
    diagnostics: [expect.stringContaining("plugin disabled")],
  })
})
