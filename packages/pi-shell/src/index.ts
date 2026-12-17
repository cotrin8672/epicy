import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import {
  createLocalBashOperations,
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  type ExtensionAPI,
  type ExtensionContext,
  getAgentDir,
  truncateTail,
} from "@earendil-works/pi-coding-agent"
import { loadConfig } from "@internal/config"
import { type Events, sameScope, scopeFrom } from "@internal/contracts"
import { type Static, Type } from "typebox"
import { parseJobCommand, resolveWaitSeconds } from "./domain/command.ts"
import { isRunning, type Job, type JobEvent, newJob, transition } from "./domain/job.ts"
import { BoundedLog, cleanOutput, logText } from "./domain/output.ts"

const NOTICE_TYPE = "harness.shell.v1"
/** How long a stop waits for the killed process to report back. */
const STOP_GRACE_MS = 10_000

const schema = Type.Object(
  {
    enabled: Type.Boolean(),
    waitSeconds: Type.Number({ minimum: 0 }),
    // shortcut: only false is implemented; early return for dev servers needs a health check per server.
    earlyServerReturn: Type.Literal(false),
    maxLogMiB: Type.Number({ exclusiveMinimum: 0 }),
  },
  { additionalProperties: false },
)
type Config = Static<typeof schema>
const defaults: Config = {
  enabled: true,
  waitSeconds: 120,
  earlyServerReturn: false,
  maxLogMiB: 32,
}

const parameters = Type.Object({
  command: Type.String({ description: "Shell command to execute" }),
  wait_s: Type.Optional(
    Type.Number({
      description: "Seconds to wait before the command continues as a background job",
    }),
  ),
  cwd: Type.Optional(Type.String({ description: "Working directory (default: the session cwd)" })),
})

/** One running or finished command. `job` is the pure state machine; the rest is I/O. */
type Entry = {
  id: string
  command: string
  startedAt: number
  endedAt?: number
  logPath: string
  log: BoundedLog
  decoder: TextDecoder
  controller: AbortController
  done: PromiseWithResolvers<void>
  job: Job
}

export default function shell(pi: ExtensionAPI) {
  let config: Config | undefined
  let ctx: ExtensionContext | undefined
  // shortcut: the ledger lives in this process only; after a restart old jobs are unknown (plan ch.06
  // persists it to disk). Upgrade when /resume must list jobs of an earlier process.
  const jobs = new Map<string, Entry>()
  const pendingNotices: string[] = []
  let seq = 0

  const running = () => [...jobs.values()].filter((e) => isRunning(e.job.state)).length
  const publish = () => {
    if (ctx)
      pi.events.emit("harness.v1.jobs", {
        ...scopeFrom(ctx),
        seq: ++seq,
        running: running(),
      } satisfies Events["harness.v1.jobs"])
  }

  let unsubscribe: (() => void) | undefined

  pi.on("session_start", (_event, startCtx) => {
    const loaded = loadConfig(startCtx, "shell", schema, defaults)
    for (const message of loaded.diagnostics) startCtx.ui.notify(message, "warning")
    config = loaded.config?.enabled ? loaded.config : undefined
    ctx = startCtx
    jobs.clear() // jobs belong to one session
    pendingNotices.length = 0
    unsubscribe = pi.events.on("harness.v1.jobs.query", (data) => {
      if (ctx && sameScope(data as Events["harness.v1.jobs.query"], scopeFrom(ctx))) publish()
    })
    // Registered only when enabled, so a disabled plugin leaves Pi's own bash in place.
    if (config) registerBash(config)
  })

  pi.on("session_shutdown", () => {
    for (const entry of jobs.values()) apply(entry, { type: "stop" })
    unsubscribe?.()
    ctx = undefined
  })

  // Completion notices of background jobs ride along at the next turn boundary; never `continue`.
  pi.on("turn_end", (event) => {
    if (pendingNotices.length === 0) return
    const notices = pendingNotices.splice(0).map((content) => ({
      type: "custom_message" as const,
      customType: NOTICE_TYPE,
      content,
      display: true,
    }))
    return { entries: [...event.entries, ...notices] }
  })

  // A notice that arrived after the last boundary is shown now and kept for the next user input.
  pi.on("agent_settled", (_event, settledCtx) => {
    for (const text of pendingNotices.splice(0)) deliverWhileIdle(settledCtx, text)
  })

  pi.registerCommand("hjobs", {
    description: "List pi-shell jobs of this session",
    handler: async (_args, commandCtx) => {
      const lines = [...jobs.values()].map(
        (e) => `${e.id} ${e.job.state} ${elapsed(e)}ms ${e.command}`,
      )
      commandCtx.ui.notify(lines.join("\n") || "pi-shell: no jobs", "info")
    },
  })

  function deliverWhileIdle(target: ExtensionContext, text: string) {
    target.ui.notify(text.split("\n")[0]!, "info")
    pi.sendMessage(
      { customType: NOTICE_TYPE, content: text, display: true },
      { deliverAs: "nextTurn" },
    )
  }

  function apply(entry: Entry, event: JobEvent) {
    const { job, effects } = transition(entry.job, event)
    if (job === entry.job) return
    entry.job = job
    if (effects.includes("kill")) entry.controller.abort()
    if (job.state !== "finished") return
    entry.endedAt = Date.now()
    entry.log.append(entry.decoder.decode())
    void writeLog(entry)
    entry.done.resolve()
    publish()
    if (!effects.includes("notify")) return
    const text = `${statusLine(entry)}\ncommand: ${entry.command}\nlog: ${entry.logPath}\n\n${output(entry)}`
    if (ctx?.isIdle()) deliverWhileIdle(ctx, text)
    else pendingNotices.push(text)
  }

  function start(command: string, cwd: string, maxLogBytes: number): Entry {
    const id = `job-${jobs.size + 1}`
    const dir = join(
      getAgentDir(),
      "epicy",
      "shell",
      ctx!.sessionManager.getSessionId().replace(/[^\w.-]/g, "_"),
    )
    const entry: Entry = {
      id,
      command,
      startedAt: Date.now(),
      logPath: join(dir, `${id}.log`),
      log: new BoundedLog(maxLogBytes),
      decoder: new TextDecoder(),
      controller: new AbortController(),
      done: Promise.withResolvers<void>(),
      job: newJob(),
    }
    jobs.set(id, entry)
    // Pi's own backend: Pi resolves the shell (Git Bash on Windows) and kills the process tree.
    // The job's own signal, not the tool call's, so ending a turn never kills a background job.
    // Honour the user's shellPath setting like Pi's own bash does.
    const shellPath = pi.getSettings().shellPath
    createLocalBashOperations(shellPath ? { shellPath } : {})
      .exec(command, cwd, {
        onData: (data) => entry.log.append(entry.decoder.decode(data, { stream: true })),
        signal: entry.controller.signal,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
          PAGER: "cat",
          GIT_PAGER: "cat",
          NO_COLOR: "1",
        },
      })
      .then(
        ({ exitCode }) => apply(entry, { type: "exited", exitCode }),
        (error: unknown) =>
          // While stopping, a rejected exec is Pi reporting the abort, not a start failure.
          apply(
            entry,
            entry.job.state === "stopping"
              ? { type: "exited", exitCode: null }
              : { type: "spawn_failed", message: String(error) },
          ),
      )
    apply(entry, { type: "spawned" })
    publish()
    return entry
  }

  function registerBash(config: Config) {
    const maxLogBytes = Math.round(config.maxLogMiB * 1024 * 1024)
    pi.registerTool({
      name: "bash",
      label: "bash",
      description:
        `Execute a bash command. Waits up to wait_s seconds (default ${config.waitSeconds}); a command still ` +
        "running after that keeps running as a background job and its jobId is returned. Use the exact " +
        "commands `pi-job wait <jobId> [seconds]` and `pi-job stop <jobId>` to manage it. " +
        `Output is truncated to the last ${DEFAULT_MAX_LINES} lines or ${DEFAULT_MAX_BYTES / 1024}KB.`,
      promptSnippet: "Execute bash commands (ls, grep, find, etc.)",
      promptGuidelines: [
        "Use `pi-job wait <jobId>` in the bash tool to wait for a background job instead of sleep loops.",
      ],
      parameters,
      prepareArguments(args) {
        const input = (args ?? {}) as Record<string, unknown>
        if (input.timeout === undefined) return input as Static<typeof parameters>
        if (input.wait_s !== undefined)
          throw new Error("pass either wait_s or the legacy timeout, not both")
        const { timeout, ...rest } = input
        return { ...rest, wait_s: timeout } as Static<typeof parameters>
      },
      async execute(_id, params, signal, _onUpdate, toolCtx) {
        ctx = toolCtx
        const management = parseJobCommand(params.command)
        if (management) {
          const entry = jobs.get(management.jobId)
          if (!entry)
            throw new Error(`unknown job ${management.jobId}: jobs live in this Pi process only`)
          if (management.action === "stop") {
            apply(entry, { type: "stop" })
            await waitFor(entry, STOP_GRACE_MS)
          } else {
            await waitFor(entry, (management.seconds ?? config.waitSeconds) * 1000, signal)
          }
          return result(entry)
        }

        const entry = start(params.command, resolve(toolCtx.cwd, params.cwd ?? "."), maxLogBytes)
        const outcome = await waitFor(
          entry,
          resolveWaitSeconds(params.wait_s, config.waitSeconds) * 1000,
          signal,
        )
        if (outcome === "aborted") {
          apply(entry, { type: "stop" })
          await waitFor(entry, STOP_GRACE_MS)
        } else if (outcome === "timeout") {
          apply(entry, { type: "wait_elapsed" }) // no-op when the exit already won the race
          await writeLog(entry)
        }
        return result(entry)
      },
    })
  }
}

const elapsed = (e: Entry) => (e.endedAt ?? Date.now()) - e.startedAt
const output = (e: Entry) =>
  truncateTail(cleanOutput(logText(e.log.snapshot())).trimEnd() || "(no output)").content

function statusLine(e: Entry): string {
  const o = e.job.outcome
  const state = !o ? "running" : o.kind === "exited" ? "completed" : o.kind
  const detail = !o
    ? ""
    : o.kind === "failed_to_start"
      ? ` (${o.message})`
      : ` (exitCode ${o.exitCode ?? "none"})`
  return `${state}${detail}: ${e.id} after ${elapsed(e)}ms`
}

function result(e: Entry) {
  const o = e.job.outcome
  const state = !o ? "running" : o.kind === "exited" ? "completed" : o.kind
  const hint = o ? "" : `\nwait: pi-job wait ${e.id} [seconds]\nstop: pi-job stop ${e.id}`
  const text = `${statusLine(e)}\nlog: ${e.logPath}${hint}\n\n${output(e)}`
  const exitCode = o && o.kind !== "failed_to_start" ? o.exitCode : null
  return {
    content: [{ type: "text" as const, text }],
    details: { state, jobId: e.id, exitCode, durationMs: elapsed(e), logPath: e.logPath },
    // Like Pi's own bash: a non-zero exit, a cancel or a start failure is an error result.
    isError: o !== undefined && (o.kind !== "exited" || o.exitCode !== 0),
  }
}

async function writeLog(e: Entry) {
  // The log file is a convenience for later reads; the tool result already carries the output.
  await mkdir(join(e.logPath, ".."), { recursive: true }).catch(() => undefined)
  await writeFile(e.logPath, cleanOutput(logText(e.log.snapshot()))).catch(() => undefined)
}

/** Wait until the job finished, the time is up, or the call is aborted. */
function waitFor(
  e: Entry,
  ms: number,
  signal?: AbortSignal,
): Promise<"done" | "timeout" | "aborted"> {
  if (e.job.state === "finished") return Promise.resolve("done")
  if (signal?.aborted) return Promise.resolve("aborted")
  return new Promise((settle) => {
    const timer = setTimeout(() => finish("timeout"), ms)
    const onAbort = () => finish("aborted")
    function finish(outcome: "done" | "timeout" | "aborted") {
      clearTimeout(timer)
      signal?.removeEventListener("abort", onAbort)
      settle(outcome)
    }
    signal?.addEventListener("abort", onAbort, { once: true })
    void e.done.promise.then(() => finish("done"))
  })
}
