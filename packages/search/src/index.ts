import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { loadConfig } from "@internal/config"
import { type Static, Type } from "typebox"
import { runRg } from "./adapters/rg.ts"
import { formatResults, rgArgs, summarize } from "./domain/search.ts"

const schema = Type.Object(
  {
    enabled: Type.Boolean(),
    expose: Type.Union([Type.Literal("off"), Type.Literal("direct")]),
    limit: Type.Integer({ minimum: 1 }),
    perFile: Type.Integer({ minimum: 1 }),
  },
  { additionalProperties: false },
)
type Config = Static<typeof schema>
const defaults: Config = { enabled: true, expose: "direct", limit: 50, perFile: 5 }

const parameters = Type.Object({
  pattern: Type.String({ description: "Regular expression to search for (ripgrep syntax)" }),
  path: Type.Optional(Type.String({ description: "File or directory to search (default: .)" })),
  glob: Type.Optional(
    Type.String({ description: "Only search files matching this glob, e.g. *.ts" }),
  ),
})

export default function search(pi: ExtensionAPI) {
  let registered = false

  pi.on("session_start", async (_event, ctx) => {
    const { config, diagnostics } = loadConfig(ctx, "search", schema, defaults)
    for (const message of diagnostics) ctx.ui.notify(message, "warning")
    // shortcut: the tool is registered once per process; changing expose/limit needs /reload.
    if (!config?.enabled || config.expose !== "direct" || registered) return
    const rg = await pi.exec("rg", ["--version"]).catch(() => undefined)
    if (rg?.code !== 0) {
      ctx.ui.notify("pi-search: rg (ripgrep) not found, search tool not registered", "warning")
      return
    }
    registered = true
    register(pi, config)
  })
}

function register(pi: ExtensionAPI, config: Config) {
  pi.registerTool({
    name: "search",
    label: "search",
    description:
      "Search file contents for a regular expression with ripgrep. Matches are spread across files: " +
      `at most ${config.limit} matches, ${config.perFile} per file. Use find for file names.`,
    promptSnippet: "Search file contents for a regular expression",
    parameters,
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const run = await runRg({
        cwd: ctx.cwd,
        args: rgArgs({
          pattern: params.pattern,
          path: params.path ?? ".",
          glob: params.glob,
          perFile: config.perFile,
        }),
        stopAfter: config.limit * config.perFile,
        signal,
      })
      if (run.aborted) throw new Error("search aborted")
      // Exit 1 means "no matches"; 2 means a bad pattern or an unreadable path.
      if (!run.stoppedEarly && run.exitCode > 1)
        throw new Error(run.stderr.trim() || `rg exited with ${run.exitCode}`)
      const details = summarize(run.matches, { ...config, stoppedEarly: run.stoppedEarly })
      return { content: [{ type: "text", text: formatResults(details) }], details }
    },
  })
}
