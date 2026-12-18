import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createJsonlQueue, pruneOldFiles } from "../src/store.ts"

const DAY = 24 * 60 * 60 * 1000
let dir = ""
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "epicy-telemetry-"))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe("createJsonlQueue", () => {
  it("creates the directory and appends each batch once, in order", async () => {
    const file = join(dir, "nested", "q.jsonl")
    const queue = createJsonlQueue(file)
    queue.append({ n: 1 })
    await queue.flush()
    queue.append({ n: 2 })
    await queue.flush()
    await queue.flush()
    expect(await readFile(file, "utf8")).toBe('{"n":1}\n{"n":2}\n')
    expect(queue.dropped()).toBe(0)
  })

  it("bounds the pre-flush buffer and counts overflow as dropped", async () => {
    const file = join(dir, "bounded.jsonl")
    const queue = createJsonlQueue(file, { maxPending: 2 })
    queue.append({ n: 1 })
    queue.append({ n: 2 })
    queue.append({ n: 3 })
    expect(queue.dropped()).toBe(1)
    await queue.flush()
    expect(await readFile(file, "utf8")).toBe('{"n":1}\n{"n":2}\n')
  })

  it("counts records it could not write instead of throwing", async () => {
    await writeFile(join(dir, "blocker"), "not a directory")
    const queue = createJsonlQueue(join(dir, "blocker", "q.jsonl"))
    queue.append({ n: 1 })
    queue.append({ n: 2 })
    await queue.flush()
    expect(queue.dropped()).toBe(2)
  })
})

describe("pruneOldFiles", () => {
  it("deletes only .jsonl files older than retentionDays", async () => {
    const now = Date.UTC(2026, 0, 20)
    const age = async (name: string, days: number) => {
      await writeFile(join(dir, name), "{}\n")
      const time = new Date(now - days * DAY)
      await utimes(join(dir, name), time, time)
    }
    await age("old.jsonl", 20)
    await age("fresh.jsonl", 2)
    await age("notes.txt", 30)

    expect(await pruneOldFiles(dir, 14, now)).toEqual(["old.jsonl"])
    expect((await readdir(dir)).sort()).toEqual(["fresh.jsonl", "notes.txt"])
  })

  it("returns nothing when the directory does not exist", async () => {
    expect(await pruneOldFiles(join(dir, "missing"), 14, Date.now())).toEqual([])
  })
})
