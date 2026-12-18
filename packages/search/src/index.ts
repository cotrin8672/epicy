import { stat } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent"
import { loadConfig } from "@internal/config"
import { type Static, Type } from "typebox"
import { runRg } from "./adapters/rg.ts"
import { formatResults, rgArgs, summarize } from "./domain/search.ts"

const schema = Type.Object(
  {
    enabled: Type.Boolean(),
    limit: Type.Integer({ minimum: 1 }),
    perFile: Type.Integer({ minimum: 1 }),
  },
  { additionalProperties: false },
)
type Config = Static<typeof schema>
const defaults: Config = { enabled: true, limit: 50, perFile: 5 }

// Same parameters as Pi's own grep, so a model's habits keep working.
const parameters = Type.Object({
  pattern: Type.String({ description: "Search pattern (regex or literal string)" }),
  path: Type.Optional(
    Type.String({ description: "Directory or file to search (default: current directory)" }),
  ),
  glob: Type.Optional(
    Type.String({
      description:
        "Filter files by glob pattern relative to path, e.g. 'src/**/*.ts'. Without '/', e.g. '*.ts', it matches file names at any depth",
    }),
  ),
  ignoreCase: Type.Optional(
    Type.Boolean({ description: "Case-insensitive search (default: false)" }),
  ),
  literal: Type.Optional(
    Type.Boolean({
      description: "Treat pattern as literal string instead of regex (default: false)",
    }),
  ),
  context: Type.Optional(
    Type.Number({
      description: "Number of lines to show before and after each match (default: 0)",
    }),
  ),
  limit: Type.Optional(Type.Number({ description: "Maximum number of matches to return" })),
})

/** `rg` on PATH, or the copy Pi downloaded into its agent directory. */
async function findRg(pi: ExtensionAPI): Promise<string | undefined> {
  const bundled = join(getAgentDir(), "bin", process.platform === "win32" ? "rg.exe" : "rg")
  for (const command of ["rg", bundled]) {
    const run = await pi.exec(command, ["--version"]).catch(() => undefined)
    if (run?.code === 0) return command
  }
  return undefined
}

/** The same path spellings Pi's file tools accept: a leading "@" is dropped, "~" is the home. */
function expandPath(input: string): string {
  const path = input.startsWith("@") ? input.slice(1) : input
  if (path === "~") return homedir()
  return path.startsWith("~/") || path.startsWith("~\\") ? join(homedir(), path.slice(2)) : path
}

export default function search(pi: ExtensionAPI) {
  let registered = false

  pi.on("session_start", async (_event, ctx) => {
    const { config, diagnostics } = loadConfig(ctx, "search", schema, defaults)
    for (const message of diagnostics) ctx.ui.notify(message, "warning")
    // shortcut: the tool is registered once per process; changing limit/perFile needs /reload.
    if (!config?.enabled || registered) return
    // Without rg, Pi's own grep (which fetches its own rg) stays in place.
    const rg = await findRg(pi)
    if (!rg) {
      ctx.ui.notify("@epicy/search: rg (ripgrep) not found, Pi's own grep stays", "warning")
      return
    }
    registered = true
    register(pi, config, rg)
    // Pi does not enable grep by default; installing this plugin is the request for it.
    pi.setActiveTools([...new Set([...pi.getActiveTools(), "grep"])])
  })
}

/** Replaces Pi's grep: same parameters, but one busy file cannot fill the result. */
function register(pi: ExtensionAPI, config: Config, rg: string) {
  pi.registerTool({
    name: "grep",
    label: "grep",
    description:
      "Search file contents for a pattern. Returns matching lines with file paths and line numbers. " +
      "Respects .gitignore. Matches are spread across files: every file shows one match before any " +
      `file shows a second, at most ${config.limit} matches and ${config.perFile} per file. ` +
      "Hidden files are searched, except .git and secrets (.env*, .ssh, *.pem, *.key, id_rsa*).",
    promptSnippet: "Search file contents for patterns (respects .gitignore)",
    parameters,
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const searchPath = resolve(ctx.cwd, expandPath(params.path ?? "."))
      const info = await stat(searchPath).catch(() => undefined)
      if (!info) throw new Error(`Path not found: ${searchPath}`)
      const contextLines = Math.min(Math.max(Math.floor(params.context ?? 0), 0), 20)
      const limit = Math.min(Math.max(Math.floor(params.limit ?? config.limit), 1), config.limit)
      const run = await runRg({
        command: rg,
        // A directory is searched from inside, so a glob is relative to it (like Pi's grep).
        cwd: info.isDirectory() ? searchPath : dirname(searchPath),
        args: rgArgs({
          pattern: params.pattern,
          target: info.isDirectory() ? "." : basename(searchPath),
          glob: params.glob,
          perFile: config.perFile,
          ignoreCase: params.ignoreCase,
          literal: params.literal,
          context: contextLines,
        }),
        stopAfter: limit * config.perFile,
        signal,
      })
      if (run.aborted) throw new Error("grep aborted")
      // Exit 1 means "no matches"; 2 means a bad pattern or an unreadable path.
      if (!run.stoppedEarly && run.exitCode > 1)
        throw new Error(run.stderr.trim() || `rg exited with ${run.exitCode}`)
      const details = summarize(run.matches, {
        limit,
        perFile: config.perFile,
        stoppedEarly: run.stoppedEarly,
        context: run.context,
        contextLines,
      })
      return { content: [{ type: "text", text: formatResults(details) }], details }
    },
  })
}
