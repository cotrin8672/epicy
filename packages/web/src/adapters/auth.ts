import { mkdir, readFile, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { getAgentDir, readStoredCredential } from "@earendil-works/pi-coding-agent"

const PROVIDER = "exa"

/** Exa API key from the environment or Pi's auth.json (`exa` api_key credential). */
export function readExaApiKey(): string | undefined {
  const env = process.env.EXA_API_KEY?.trim()
  if (env) return env
  const stored = readStoredCredential(PROVIDER)
  return stored?.type === "api_key" && typeof stored.key === "string" && stored.key.length > 0
    ? stored.key
    : undefined
}

export function hasStoredExaKey(): boolean {
  return readExaApiKey() !== undefined
}

function authPath(): string {
  return join(getAgentDir(), "auth.json")
}

async function readAuthFile(): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(authPath(), "utf8"))
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

/** Store the key in Pi's auth.json, never in harness.json. */
export async function saveExaApiKey(key: string): Promise<void> {
  const path = authPath()
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const data = await readAuthFile()
  data[PROVIDER] = { type: "api_key", key }
  await writeFile(path, `${JSON.stringify(data, null, 2)}\n`, { encoding: "utf8", mode: 0o600 })
}

export async function deleteExaApiKey(): Promise<void> {
  const path = authPath()
  const data = await readAuthFile()
  if (!(PROVIDER in data)) return
  delete data[PROVIDER]
  await writeFile(path, `${JSON.stringify(data, null, 2)}\n`, { encoding: "utf8", mode: 0o600 })
}
