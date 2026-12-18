import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  deleteExaApiKey,
  hasStoredExaKey,
  readExaApiKey,
  saveExaApiKey,
} from "../src/adapters/auth.ts"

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
    expect(hasStoredExaKey()).toBe(false)
    await saveExaApiKey("exa-key-1")
    expect(readExaApiKey()).toBe("exa-key-1")
    expect(hasStoredExaKey()).toBe(true)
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
    await expect(saveExaApiKey("stored")).rejects.toThrow("refusing to overwrite")
    expect(await readFile(join(dir, "auth.json"), "utf8")).toBe("{broken")
    await writeFile(join(dir, "auth.json"), "[]", "utf8")
    await expect(saveExaApiKey("stored")).rejects.toThrow("not a JSON object")
    await writeFile(join(dir, "auth.json"), "{}", "utf8")
    await saveExaApiKey("stored")
    expect(readExaApiKey()).toBe("stored")
    process.env.EXA_API_KEY = "  from-env  "
    expect(readExaApiKey()).toBe("from-env")
  })
})
