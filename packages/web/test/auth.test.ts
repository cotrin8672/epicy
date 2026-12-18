import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  deleteExaApiKey,
  envExaApiKey,
  readExaApiKey,
  saveExaApiKey,
  storedExaKey,
} from "../src/adapters/auth.ts"
import { type AuthFacts, authLabel, authSource, logoutReport } from "../src/domain/auth.ts"

let dir = ""
let previousAgentDir: string | undefined
let previousEnvKey: string | undefined

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "epicy-web-auth-"))
  previousAgentDir = process.env.PI_CODING_AGENT_DIR
  previousEnvKey = process.env.EXA_API_KEY
  process.env.PI_CODING_AGENT_DIR = dir
  delete process.env.EXA_API_KEY
})

afterEach(async () => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir
  if (previousEnvKey === undefined) delete process.env.EXA_API_KEY
  else process.env.EXA_API_KEY = previousEnvKey
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

describe("Exa credential storage (Pi auth.json)", () => {
  it("saves, reads and deletes the key without touching other providers", async () => {
    expect(readExaApiKey()).toBeUndefined()
    expect(storedExaKey()).toEqual({ state: "absent" })
    await saveExaApiKey("exa-key-1")
    expect(readExaApiKey()).toBe("exa-key-1")
    expect(storedExaKey()).toEqual({ state: "present", key: "exa-key-1" })
    const stored = JSON.parse(await readFile(join(dir, "auth.json"), "utf8")) as Record<
      string,
      unknown
    >
    expect(stored.exa).toEqual({ type: "api_key", key: "exa-key-1" })

    await writeFile(
      join(dir, "auth.json"),
      JSON.stringify({ other: { type: "api_key", key: "other-key" } }),
      "utf8",
    )
    await saveExaApiKey("exa-key-2")
    let data = JSON.parse(await readFile(join(dir, "auth.json"), "utf8")) as Record<string, unknown>
    expect(data.exa).toEqual({ type: "api_key", key: "exa-key-2" })
    expect(data.other).toEqual({ type: "api_key", key: "other-key" })

    await deleteExaApiKey()
    expect(readExaApiKey()).toBeUndefined()
    data = JSON.parse(await readFile(join(dir, "auth.json"), "utf8")) as Record<string, unknown>
    expect(data.exa).toBeUndefined()
    expect(data.other).toEqual({ type: "api_key", key: "other-key" })
    await deleteExaApiKey() // no exa entry: no-op
  })

  it("refuses to overwrite a malformed auth.json and prefers EXA_API_KEY", async () => {
    await writeFile(join(dir, "auth.json"), "{broken", "utf8")
    expect(readExaApiKey()).toBeUndefined()
    expect(storedExaKey()).toEqual({ state: "unreadable" })
    await expect(saveExaApiKey("stored")).rejects.toThrow("refusing to overwrite")
    expect(await readFile(join(dir, "auth.json"), "utf8")).toBe("{broken")
    await writeFile(join(dir, "auth.json"), "[]", "utf8")
    expect(storedExaKey()).toEqual({ state: "unreadable" })
    await expect(saveExaApiKey("stored")).rejects.toThrow("not a JSON object")
    await writeFile(join(dir, "auth.json"), "{}", "utf8")
    await saveExaApiKey("stored")
    expect(readExaApiKey()).toBe("stored")
    process.env.EXA_API_KEY = "  from-env  "
    expect(readExaApiKey()).toBe("from-env")
    expect(envExaApiKey()).toBe("from-env")
    expect(storedExaKey()).toEqual({ state: "present", key: "stored" })
    process.env.EXA_API_KEY = "   "
    expect(envExaApiKey()).toBeUndefined()
    expect(readExaApiKey()).toBe("stored")
  })

  it("reads a stored key behind a BOM and ignores a non-api_key exa entry", async () => {
    await writeFile(join(dir, "auth.json"), '\uFEFF{"exa":{"type":"api_key","key":"k"}}', "utf8")
    expect(storedExaKey()).toEqual({ state: "present", key: "k" })
    await writeFile(join(dir, "auth.json"), '{"exa":{"type":"oauth","key":"k"}}', "utf8")
    expect(storedExaKey()).toEqual({ state: "absent" })
    await writeFile(join(dir, "auth.json"), '{"exa":{"type":"api_key","key":""}}', "utf8")
    expect(storedExaKey()).toEqual({ state: "absent" })
  })
})

describe("auth source and logout report", () => {
  const facts = (over: Partial<AuthFacts> = {}): AuthFacts => ({
    envKey: false,
    stored: "absent",
    mcpTool: false,
    ...over,
  })

  it.each([
    [facts(), "anonymous"],
    [facts({ mcpTool: true }), "oauth"],
    [facts({ stored: "present", mcpTool: true }), "api-key"],
    [facts({ envKey: true, stored: "present", mcpTool: true }), "environment"],
    [facts({ stored: "unreadable", mcpTool: true }), "unknown"],
    [facts({ envKey: true, stored: "unreadable" }), "environment"],
  ] as const)("%o is %s", (input, expected) => {
    expect(authSource(input)).toBe(expected)
  })

  it("labels every source", () => {
    expect(authLabel("environment")).toBe("API key from the EXA_API_KEY environment variable")
    expect(authLabel("api-key")).toBe("API key stored in Pi's auth.json")
    expect(authLabel("oauth")).toBe("OAuth through Pi's MCP connection (/mcp)")
    expect(authLabel("anonymous")).toBe("anonymous (free, rate limited)")
    expect(authLabel("unknown")).toBe("unknown (auth.json cannot be read)")
  })

  it("only reports success when searches really are anonymous afterwards", () => {
    expect(logoutReport({ after: "anonymous", unregisteredMcp: false })).toEqual({
      level: "info",
      message: "Exa credentials removed; searches are anonymous now (free, rate limited).",
    })
    expect(logoutReport({ after: "environment", unregisteredMcp: false })).toEqual({
      level: "warning",
      message:
        "Stored credentials removed, but EXA_API_KEY is set in the environment and is still used. Unset it to search anonymously.",
    })
    expect(logoutReport({ after: "oauth", unregisteredMcp: false }).message).toBe(
      "Stored credentials removed, but an Exa MCP server from your mcp.json is still signed in and used; sign out with /mcp.",
    )
    expect(logoutReport({ after: "unknown", unregisteredMcp: false }).level).toBe("warning")
    expect(logoutReport({ after: "api-key", unregisteredMcp: false }).level).toBe("warning")
  })

  it("reports a failed removal and the OAuth tokens that stay in Pi's MCP store", () => {
    expect(
      logoutReport({ removeError: "EACCES", after: "api-key", unregisteredMcp: true }),
    ).toEqual({
      level: "warning",
      message:
        "Could not remove the stored Exa API key (EACCES); searches still use it. An OAuth sign-in stays in Pi's MCP credentials; remove it with /mcp.",
    })
    expect(logoutReport({ after: "anonymous", unregisteredMcp: true })).toEqual({
      level: "info",
      message:
        "Exa credentials removed; searches are anonymous now (free, rate limited). An OAuth sign-in stays in Pi's MCP credentials; remove it with /mcp.",
    })
  })
})
