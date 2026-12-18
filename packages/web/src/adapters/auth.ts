import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { readFileSync } from "node:fs"
import { getAgentDir } from "@earendil-works/pi-coding-agent"

const PROVIDER = "exa"

/** EXA_API_KEY, when set and not blank. */
export function envExaApiKey(): string | undefined {
  return process.env.EXA_API_KEY?.trim() || undefined
}

/** The key stored in Pi's auth.json, whether there is none, or that the file cannot be read. */
export function storedExaKey():
  | { state: "present"; key: string }
  | { state: "absent" }
  | { state: "unreadable" } {
  let raw: string
  try {
    raw = readFileSync(authPath(), "utf8")
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? { state: "absent" }
      : { state: "unreadable" }
  }
  let data: unknown
  try {
    data = JSON.parse(raw.replace(/^\uFEFF/, ""))
  } catch {
    return { state: "unreadable" }
  }
  if (typeof data !== "object" || data === null || Array.isArray(data))
    return { state: "unreadable" }
  const entry = (data as Record<string, unknown>)[PROVIDER] as
    | { type?: unknown; key?: unknown }
    | undefined
  return entry?.type === "api_key" && typeof entry.key === "string" && entry.key.length > 0
    ? { state: "present", key: entry.key }
    : { state: "absent" }
}

/** The key the next search uses: EXA_API_KEY first, then the stored one. */
export function readExaApiKey(): string | undefined {
  const env = envExaApiKey()
  if (env) return env
  const stored = storedExaKey()
  return stored.state === "present" ? stored.key : undefined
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
