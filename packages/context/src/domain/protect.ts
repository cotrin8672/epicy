/** Metadata of one tool result still visible in context (age 0 = current turn). */
export type ToolResultMeta = {
  id: string
  tool: string
  age: number
  tokens: number
  text: string
  hasError: boolean
  path?: string | undefined
  command?: string | undefined
  masked?: boolean | undefined
}

export type ProtectedResult = ToolResultMeta & {
  protected: boolean
  duplicate: boolean
  stubText: string
  protection: string
}

const SHELL_TOOLS = new Set(["bash", "powershell", "shell"])
const EDIT_TOOLS = new Set(["write", "edit", "apply_patch"])
const TEST_COMMAND =
  /\b(test|vitest|jest|pytest|cargo\s+test|npm\s+test|pnpm\s+test|tsc|typecheck|lint|build|check)\b/i

export function isTestCommand(command: string | undefined): boolean {
  return command !== undefined && TEST_COMMAND.test(command)
}

/** The stub that replaces a masked tool result in the model's context. */
export function formatStub(meta: Pick<ToolResultMeta, "tool" | "tokens" | "path">): string {
  const file = meta.path ? `\nFile: ${meta.path}` : ""
  return `[Earlier ${meta.tool} result omitted.${file}\nOriginal size: ~${meta.tokens} tokens.\nRead again if needed.]`
}

/**
 * Rule-based protection (plan 5.3): latest turn, unresolved errors, recent test results, the read
 * that grounds an edit, and subagent reports are protected; old reads/search/logs/web pages are
 * candidates and exact duplicates are marked to be trimmed first. No model calls are made.
 */
export function classifyResults(
  metas: readonly ToolResultMeta[],
  options: { recentTestTurns?: number } = {},
): ProtectedResult[] {
  const recentTestTurns = options.recentTestTurns ?? 2
  const newestSuccess = new Map<string, number>()
  const newestReadByPath = new Map<string, number>() // path -> smallest age (newest)
  const editedPaths = new Set<string>()
  for (const meta of metas) {
    if (!meta.hasError) {
      const current = newestSuccess.get(meta.tool)
      if (current === undefined || meta.age < current) newestSuccess.set(meta.tool, meta.age)
    }
    if (meta.tool === "read" && meta.path) {
      const current = newestReadByPath.get(meta.path)
      if (current === undefined || meta.age < current) newestReadByPath.set(meta.path, meta.age)
    }
    if (EDIT_TOOLS.has(meta.tool) && meta.path) editedPaths.add(meta.path)
  }

  const first = metas.map((meta) => {
    let protection = ""
    if (meta.masked) protection = "already masked"
    else if (meta.age === 0) protection = "current turn"
    else if (meta.tool === "spawn_subagent") protection = "subagent report"
    else if (
      SHELL_TOOLS.has(meta.tool) &&
      isTestCommand(meta.command) &&
      meta.age <= recentTestTurns
    ) {
      protection = "recent test result"
    } else if (meta.hasError) {
      const success = newestSuccess.get(meta.tool)
      // An error is unresolved until the same tool succeeds at a later (smaller) age.
      if (success === undefined || success >= meta.age) protection = "unresolved error"
    } else if (
      meta.tool === "read" &&
      meta.path !== undefined &&
      editedPaths.has(meta.path) &&
      newestReadByPath.get(meta.path) === meta.age
    ) {
      protection = "edit basis"
    }
    return { ...meta, protected: protection !== "", protection }
  })

  // Duplicate old outputs are flagged (older copies first) so apply mode trims them first.
  // Compute the newest age per key first so the result does not depend on input order.
  const newestAgeByKey = new Map<string, number>()
  for (const meta of first) {
    const key = `${meta.tool}\0${meta.path ?? ""}\0${meta.text}`
    const known = newestAgeByKey.get(key)
    if (known === undefined || meta.age < known) newestAgeByKey.set(key, meta.age)
  }
  const result = first.map((meta) => {
    const key = `${meta.tool}\0${meta.path ?? ""}\0${meta.text}`
    const newest = newestAgeByKey.get(key)
    const duplicate = !meta.protected && newest !== undefined && newest < meta.age
    return {
      ...meta,
      duplicate,
      stubText: formatStub(meta),
    }
  })
  return result
}
