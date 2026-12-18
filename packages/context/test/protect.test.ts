import { describe, expect, it } from "vitest"
import {
  classifyResults,
  formatStub,
  isTestCommand,
  type ToolResultMeta,
} from "../src/domain/protect.ts"

const meta = (over: Partial<ToolResultMeta> = {}): ToolResultMeta => ({
  id: "r",
  tool: "read",
  age: 3,
  tokens: 100,
  text: "content",
  hasError: false,
  ...over,
})

describe("protection rules (plan 5.3)", () => {
  it("protects the current turn, subagent reports and already masked entries", () => {
    const rows = classifyResults([
      meta({ id: "now", age: 0 }),
      meta({ id: "child", tool: "spawn_subagent", text: "report" }),
      meta({ id: "masked", masked: true }),
    ])
    expect(rows.map((row) => row.protected)).toEqual([true, true, true])
    expect(rows.map((row) => row.protection)).toEqual([
      "current turn",
      "subagent report",
      "already masked",
    ])
  })

  it("protects unresolved errors but lets an error be trimmed after the tool succeeds later", () => {
    const rows = classifyResults([
      meta({ id: "old-error", age: 5, hasError: true, text: "boom" }),
      meta({ id: "new-success", age: 2, hasError: false, text: "ok" }),
      meta({ id: "other-error", age: 4, tool: "bash", hasError: true, text: "fail" }),
    ])
    const byId = Object.fromEntries(rows.map((row) => [row.id, row.protected]))
    expect(byId).toEqual({ "old-error": false, "new-success": false, "other-error": true })
  })

  it("protects recent test results and the read that grounds an edit", () => {
    const rows = classifyResults([
      meta({ id: "test", tool: "bash", command: "npm test", age: 1 }),
      meta({ id: "old-test", tool: "bash", command: "npm test", age: 6 }),
      meta({ id: "fail-test", tool: "bash", command: "npm test", age: 1, hasError: true }),
      meta({ id: "rerun", tool: "bash", command: "git status", age: 0, text: "ok" }),
      meta({ id: "basis", tool: "read", path: "src/a.ts", age: 1, text: "file" }),
      meta({ id: "edit", tool: "edit", path: "src/a.ts", age: 0, text: "edited" }),
      meta({ id: "plain", tool: "read", path: "src/b.ts", age: 3, text: "other" }),
    ])
    const protectedIds = rows.filter((row) => row.protected).map((row) => row.id)
    expect(protectedIds).toEqual(["test", "fail-test", "rerun", "basis", "edit"])
  })

  it("treats an error with no later success as unresolved and tolerates missing commands", () => {
    const rows = classifyResults([
      meta({ id: "err", tool: "grep", age: 3, hasError: true, text: "e" }),
      meta({ id: "read", tool: "read", path: "a", age: 2, hasError: false, text: "a" }),
      meta({ id: "bash", tool: "bash", command: undefined, age: 4, text: "log" }),
      meta({ id: "test", tool: "bash", command: "cargo test", age: 9, text: "t" }),
    ])
    const byId = Object.fromEntries(rows.map((row) => [row.id, row.protection]))
    expect(byId.err).toBe("unresolved error")
    expect(byId.bash).toBe("")
    expect(byId.test).toBe("")
  })

  it("flags older exact duplicates as duplicate candidates", () => {
    const rows = classifyResults([
      meta({ id: "new", age: 1, text: "same" }),
      meta({ id: "old", age: 4, text: "same" }),
      meta({ id: "unique", age: 5, text: "different" }),
      meta({ id: "other-tool", age: 6, tool: "bash", text: "same" }),
    ])
    expect(rows.map((row) => [row.id, row.duplicate])).toEqual([
      ["new", false],
      ["old", true],
      ["unique", false],
      ["other-tool", false],
    ])
    // The same classification holds when the input arrives oldest-first.
    const reversed = classifyResults([
      meta({ id: "other-tool", age: 6, tool: "bash", text: "same" }),
      meta({ id: "unique", age: 5, text: "different" }),
      meta({ id: "old", age: 4, text: "same" }),
      meta({ id: "new", age: 1, text: "same" }),
    ])
    expect(reversed.find((row) => row.id === "old")?.duplicate).toBe(true)
    expect(reversed.find((row) => row.id === "new")?.duplicate).toBe(false)
  })

  it("recognizes test commands and formats the stub with path and size", () => {
    expect(isTestCommand("pnpm vitest run")).toBe(true)
    expect(isTestCommand("cargo test")).toBe(true)
    expect(isTestCommand("ls -la")).toBe(false)
    expect(isTestCommand(undefined)).toBe(false)
    expect(formatStub({ tool: "read", tokens: 4200, path: "src/agent.ts" })).toBe(
      "[Earlier read result omitted.\nFile: src/agent.ts\nOriginal size: ~4200 tokens.\nRead again if needed.]",
    )
    expect(formatStub({ tool: "bash", tokens: 10 })).toBe(
      "[Earlier bash result omitted.\nOriginal size: ~10 tokens.\nRead again if needed.]",
    )
  })
})
