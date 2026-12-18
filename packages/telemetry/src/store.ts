import { appendFile, mkdir, readdir, rm, stat } from "node:fs/promises"
import { dirname, join } from "node:path"

export function telemetryDir(agentDir: string): string {
  return join(agentDir, "epicy", "telemetry")
}

export function telemetryFile(agentDir: string, anonId: string): string {
  return join(telemetryDir(agentDir), `${anonId}.jsonl`)
}

const MAX_PENDING_RECORDS = 10_000

export type JsonlQueue = {
  /** Buffer one record. Never touches the filesystem. */
  append(record: unknown): void
  /** Write everything buffered so far. Resolves even when the write failed. */
  flush(): Promise<void>
  /** Records lost to write failures. */
  dropped(): number
}

/**
 * Small append-only JSONL writer. Writes are serialized and never awaited by the caller.
 * A failed write drops that batch and counts it: the session keeps its in-memory records.
 */
export function createJsonlQueue(file: string, options: { maxPending?: number } = {}): JsonlQueue {
  const maxPending = options.maxPending ?? MAX_PENDING_RECORDS
  let buffer: string[] = []
  let dropped = 0
  let chain: Promise<void> = Promise.resolve()

  const write = async (): Promise<void> => {
    if (buffer.length === 0) return
    const lines = buffer
    buffer = []
    try {
      await mkdir(dirname(file), { recursive: true })
      await appendFile(file, lines.join(""), "utf8")
    } catch {
      dropped += lines.length
    }
  }

  return {
    append(record) {
      if (buffer.length >= maxPending) {
        dropped += 1
        return
      }
      buffer.push(`${JSON.stringify(record)}\n`)
    },
    flush() {
      chain = chain.then(write)
      return chain
    },
    dropped: () => dropped,
  }
}

/** Delete telemetry files whose modification time is older than `retentionDays`. */
export async function pruneOldFiles(
  dir: string,
  retentionDays: number,
  now: number,
): Promise<string[]> {
  const cutoff = now - retentionDays * 24 * 60 * 60 * 1000
  const names = await readdir(dir).catch(() => [])
  const removed: string[] = []
  for (const name of names) {
    if (!name.endsWith(".jsonl")) continue
    const path = join(dir, name)
    try {
      if ((await stat(path)).mtimeMs < cutoff) {
        await rm(path, { force: true })
        removed.push(name)
      }
    } catch {
      // A file that vanished or cannot be read is left alone.
    }
  }
  return removed
}
