import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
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
  let raw: string
  try {
    raw = await readFile(authPath(), "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}
    throw error
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    // Never overwrite a shared auth file whose contents cannot be read safely.
    throw new Error("auth.json is not valid JSON; refusing to overwrite it")
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw new Error("auth.json is not a JSON object; refusing to overwrite it")
  return parsed as Record<string, unknown>
}

// shortcut: writes use an atomic rename but not Pi's proper-lockfile lock (AuthStorage is not
// exported); upgrade when Pi exposes a locked credential writer.
async function writeAuthFile(path: string, data: Record<string, unknown>): Promise<void> {
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temp, `${JSON.stringify(data, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  })
  await rename(temp, path)
}

/** Store the key in Pi's auth.json, never in epicy/web.json. */
export async function saveExaApiKey(key: string): Promise<void> {
  const path = authPath()
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const data = await readAuthFile()
  data[PROVIDER] = { type: "api_key", key }
  await writeAuthFile(path, data)
}

export async function deleteExaApiKey(): Promise<void> {
  const path = authPath()
  const data = await readAuthFile()
  if (!(PROVIDER in data)) return
  delete data[PROVIDER]
  await writeAuthFile(path, data)
}
