import { spawn } from "node:child_process"

export type ChildRun = { stdout: string; exitCode: number }
/** Starts one child `pi` (node running `args[0]`), pipes `input` to its stdin, resolves with stdout and exit code. */
export type RunChild = (
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; input: string; signal: AbortSignal },
) => Promise<ChildRun>

export const runChildProcess: RunChild = (args, { cwd, env, input, signal }) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...args], {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    })
    child.stdin.end(input)
    let stdout = ""
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk))
    // shortcut: stderr is dropped, so a failed child reports its exit code only; keep its tail when
    // failures need explaining.
    child.stderr.resume()
    // shortcut: kill() ends the pi process, not grandchildren it started; children are read-only
    // personas without a shell, so they should not start any.
    const onAbort = () => child.kill()
    if (signal.aborted) onAbort()
    signal.addEventListener("abort", onAbort, { once: true })
    child.on("error", (error) => reject(new Error(`could not start pi: ${error.message}`)))
    child.on("close", (code) => {
      signal.removeEventListener("abort", onAbort)
      resolve({ stdout, exitCode: code ?? 1 })
    })
  })
