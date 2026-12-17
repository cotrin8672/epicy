import { spawn } from "node:child_process"

export type ChildRun = { stdout: string; exitCode: number }
/** Starts one child `pi` (node running `args[0]`) and resolves with its stdout and exit code. */
export type RunChild = (
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; signal: AbortSignal },
) => Promise<ChildRun>

export const runChildProcess: RunChild = (args, { cwd, env, signal }) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...args], {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    })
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
