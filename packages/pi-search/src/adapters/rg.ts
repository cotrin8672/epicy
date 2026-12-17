import { spawn } from "node:child_process"
import { createInterface } from "node:readline"
import { parseRgLine, type RgMatch } from "../domain/search.ts"

export type RgRun = {
  matches: RgMatch[]
  stoppedEarly: boolean
  aborted: boolean
  exitCode: number
  stderr: string
}

/**
 * Run rg from an argument array and stop reading once `stopAfter` matches are kept, so a broad
 * pattern does not read a whole tree. rg exits 1 for "no matches" and 2 for errors.
 */
export function runRg(options: {
  cwd: string
  args: string[]
  stopAfter: number
  signal?: AbortSignal | undefined
}): Promise<RgRun> {
  return new Promise((resolve, reject) => {
    const child = spawn("rg", options.args, {
      cwd: options.cwd,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    })
    const matches: RgMatch[] = []
    let stderr = ""
    let stoppedEarly = false
    let aborted = false

    const stop = () => {
      stoppedEarly = true
      child.kill()
    }
    const onAbort = () => {
      aborted = true
      stop()
    }
    if (options.signal?.aborted) onAbort()
    options.signal?.addEventListener("abort", onAbort, { once: true })

    createInterface({ input: child.stdout }).on("line", (line) => {
      if (stoppedEarly) return
      const match = parseRgLine(line)
      if (match) matches.push(match)
      if (matches.length >= options.stopAfter) stop()
    })
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk))
    child.on("error", (error) => reject(new Error(`could not run rg: ${error.message}`)))
    child.on("close", (code) => {
      options.signal?.removeEventListener("abort", onAbort)
      resolve({ matches, stoppedEarly, aborted, exitCode: code ?? 1, stderr })
    })
  })
}
