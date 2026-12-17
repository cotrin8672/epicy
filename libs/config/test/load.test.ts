import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Type } from "typebox"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { loadConfig } from "../src/index.ts"

let agentDir = ""
let cwd = ""
beforeEach(() => {
  agentDir = mkdtempSync(join(tmpdir(), "epicy-config-"))
  cwd = mkdtempSync(join(tmpdir(), "epicy-project-"))
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir)
  writeFileSync(join(agentDir, "harness.json"), JSON.stringify({ plugins: { p: { level: 1 } } }))
  mkdirSync(join(cwd, ".pi"))
  writeFileSync(join(cwd, ".pi", "harness.json"), JSON.stringify({ plugins: { p: { level: 2 } } }))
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

it("disables the plugin when harness.json is not valid JSON", () => {
  writeFileSync(join(agentDir, "harness.json"), "{ nope")
  expect(loadConfig(ctx(false), "p", schema, { level: 0 })).toMatchObject({
    config: undefined,
    diagnostics: [expect.stringContaining("plugin disabled")],
  })
})
