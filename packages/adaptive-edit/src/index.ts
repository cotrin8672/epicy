import { mkdir, readFile, realpath, writeFile } from "node:fs/promises"
import { dirname, resolve } from "node:path"
import {
  type ExtensionAPI,
  type ExtensionContext,
  isReadToolResult,
  isToolCallEventType,
  withFileMutationQueue,
} from "@earendil-works/pi-coding-agent"
import { loadConfig } from "@internal/config"
import { type Events, scopeFrom } from "@internal/contracts"
import { type Static, Type } from "typebox"
import { decodeText, encodeLike } from "./domain/encoding.ts"
import { applyReplace, type ReplaceError, versionOf } from "./domain/replace.ts"

const schema = Type.Object(
  {
    enabled: Type.Boolean(),
    format: Type.Union([Type.Literal("native"), Type.Literal("replace")]),
    fuzzy: Type.Literal(false), // shortcut: fuzzy matching is not implemented; add it with the patch format.
  },
  { additionalProperties: false },
)
type Config = Static<typeof schema>
const defaults: Config = { enabled: true, format: "replace", fuzzy: false }

/** What the last top-level read of a real path saw. `full` = the whole file reached the model. */
type ReadRecord = { hash: string; full: boolean }
type EditResult = Events["harness.v1.edit"]["result"]

export default function adaptiveEdit(pi: ExtensionAPI) {
  const reads = new Map<string, ReadRecord>()
  let format: Config["format"] = "native"
  let registered = false

  const emit = (ctx: ExtensionContext, result: EditResult) =>
    pi.events.emit("harness.v1.edit", {
      ...scopeFrom(ctx),
      format,
      result,
    } satisfies Events["harness.v1.edit"])
  const fail = (ctx: ExtensionContext, result: EditResult, message: string): never => {
    emit(ctx, result)
    throw new Error(message)
  }

  pi.on("session_start", (_event, ctx) => {
    const { config, diagnostics } = loadConfig(ctx, "adaptive-edit", schema, defaults)
    for (const message of diagnostics) ctx.ui.notify(message, "warning")
    format = config?.enabled ? config.format : "native"
    reads.clear()
    // shortcut: tools are registered once per runtime, so switching format needs /reload.
    if (format === "replace" && !registered) {
      registered = true
      registerReplaceTools()
    }
  })

  // The version a read showed is only known for sure when the file was the same right before and
  // right after the read; a change in between leaves no record, so the next edit asks to re-read.
  const versionBeforeRead = new Map<string, string | undefined>()
  const versionNow = async (path: string, cwd: string) => {
    const real = await realpathOr(resolve(cwd, stripAt(path)))
    const bytes = await readFile(real).catch(() => undefined)
    return { real, hash: bytes && versionOf(bytes) }
  }

  // Only top-level reads count: a read inside another tool (Code Mode) never grants a write.
  pi.on("tool_call", async (event, ctx) => {
    if (format === "native" || !isToolCallEventType("read", event) || event.parentToolCallId) return
    versionBeforeRead.set(event.toolCallId, (await versionNow(event.input.path, ctx.cwd)).hash)
  })

  pi.on("tool_result", async (event, ctx) => {
    if (format === "native" || !isReadToolResult(event) || event.parentToolCallId) return
    const before = versionBeforeRead.get(event.toolCallId)
    versionBeforeRead.delete(event.toolCallId)
    const { real, hash } = await versionNow(String(event.input.path), ctx.cwd)
    if (event.isError || !hash || hash !== before) return
    const full =
      event.input.offset === undefined &&
      event.input.limit === undefined &&
      !event.details?.truncation?.truncated
    reads.set(real, { hash, full })
  })

  pi.registerCommand("edit-mode", {
    description: "Show the edit format in effect",
    handler: async (_args, ctx) => {
      ctx.ui.notify(
        `edit format: ${format}. Change "format" in epicy/adaptive-edit.json and /reload to switch.`,
        "info",
      )
    },
  })

  function registerReplaceTools() {
    pi.registerTool({
      name: "edit",
      label: "edit",
      description:
        "Edit one file by replacing an exact string. old_string must occur exactly once unless replace_all " +
        "is true. The file must have been read and unchanged since; otherwise read it again and retry.",
      promptSnippet: "Replace exact text in a file you have read",
      parameters: Type.Object({
        path: Type.String({ description: "File to edit" }),
        old_string: Type.String({ description: "Exact text to replace" }),
        new_string: Type.String({ description: "Replacement text" }),
        replace_all: Type.Optional(Type.Boolean({ description: "Replace every occurrence" })),
      }),
      async execute(_id, params, _signal, _onUpdate, ctx) {
        const target = resolve(ctx.cwd, stripAt(params.path))
        return withFileMutationQueue(target, async () => {
          const real = await realpathOr(target)
          const current = await readExisting(real)
          if (!current) return fail(ctx, "error", `cannot edit ${params.path}: file does not exist`)
          const seen = reads.get(real)
          if (seen?.hash !== versionOf(current))
            return fail(ctx, "stale", `stale: read ${params.path} again before editing it`)
          const result = applyReplace(
            current,
            params.old_string,
            params.new_string,
            params.replace_all === true,
          )
          if (!result.ok)
            return fail(
              ctx,
              result.error.kind === "ambiguous" ? "ambiguous" : "error",
              describe(result.error, params.path),
            )
          // Re-check right before writing (plan ch.08): editors outside Pi do not take Pi's lock.
          if (!(await unchanged(real, current)))
            return fail(ctx, "stale", `stale: ${params.path} changed while editing`)
          await writeFile(real, result.bytes)
          reads.set(real, { hash: versionOf(result.bytes), full: seen.full })
          emit(ctx, "ok")
          return {
            content: [
              { type: "text", text: `Replaced ${result.matches} occurrence(s) in ${params.path}.` },
            ],
            details: undefined,
          }
        })
      },
    })

    pi.registerTool({
      name: "write",
      label: "write",
      description:
        "Write a file. New files are created freely. Overwriting an existing file requires that you read " +
        "the whole file and that it has not changed since.",
      promptSnippet: "Create a file, or overwrite a file you have read in full",
      parameters: Type.Object({
        path: Type.String({ description: "File to write" }),
        content: Type.String({ description: "Complete file content" }),
      }),
      async execute(_id, params, _signal, _onUpdate, ctx) {
        const target = resolve(ctx.cwd, stripAt(params.path))
        return withFileMutationQueue(target, async () => {
          const real = await realpathOr(target)
          const existing = await readExisting(real)
          let decoded: ReturnType<typeof decodeText> | undefined
          if (existing) {
            const seen = reads.get(real)
            if (!seen?.full)
              return fail(ctx, "stale", `stale: read all of ${params.path} before overwriting it`)
            if (seen.hash !== versionOf(existing))
              return fail(ctx, "stale", `stale: ${params.path} changed since it was read`)
            decoded = decodeText(existing)
            if (!decoded.ok)
              return fail(
                ctx,
                "error",
                `refusing to overwrite ${params.path}: ${decoded.reason} file`,
              )
          } else {
            await mkdir(dirname(real), { recursive: true })
          }
          const bytes = encodeLike(params.content, decoded?.ok ? decoded : undefined)
          // "wx" refuses to create a file someone else created after our check.
          if (existing && !(await unchanged(real, existing)))
            return fail(ctx, "stale", `stale: ${params.path} changed while writing`)
          await writeFile(real, bytes, existing ? {} : { flag: "wx" })
          reads.set(real, { hash: versionOf(bytes), full: true })
          emit(ctx, "ok")
          return { content: [{ type: "text", text: `Wrote ${params.path}.` }], details: undefined }
        })
      },
    })
  }
}

async function unchanged(path: string, expected: Uint8Array): Promise<boolean> {
  const now = await readExisting(path)
  return now !== undefined && Buffer.from(now).equals(expected)
}

/** The file's bytes, or undefined when it does not exist. Any other read error is thrown. */
async function readExisting(path: string): Promise<Buffer | undefined> {
  try {
    return await readFile(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
    throw error
  }
}

// Some models prefix paths with "@"; Pi's built-in tools strip it too.
const stripAt = (path: string) => (path.startsWith("@") ? path.slice(1) : path)

const realpathOr = (path: string) => realpath(path).catch(() => path)

function describe(error: ReplaceError, path: string): string {
  switch (error.kind) {
    case "ambiguous":
      return `old_string occurs ${error.matches} times in ${path}: add surrounding text or set replace_all`
    case "not-found":
      return `old_string was not found in ${path}`
    case "empty-old":
      return "old_string must not be empty"
    case "unsupported-encoding":
      return `cannot edit ${path}: ${error.reason} file`
  }
}
