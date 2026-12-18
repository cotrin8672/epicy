import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fauxProvider } from "@earendil-works/pi-ai/compat"
import {
  createAgentSession,
  DefaultResourceLoader,
  type ExtensionFactory,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent"

type Faux = ReturnType<typeof fauxProvider>
type Step = Parameters<Faux["setResponses"]>[0][number]
type Factory = Extract<Step, (...args: never[]) => unknown>
type Context = Parameters<Factory>[0]
type Settings = Parameters<typeof SettingsManager.inMemory>[0]

export type HarnessOptions = {
  extensions: ExtensionFactory[]
  /** Scripted model replies, one per model request. */
  responses: Step[]
  /** Files created in the temp working directory before the session starts. */
  files?: Record<string, string>
  settings?: Settings
  /** Built-in extensions kept disabled; defaults to mcp, codemode and tool_search. */
  disabledBuiltinExtensions?: string[]
  /** Whether the temp project counts as trusted (default: true, like an in-memory session). */
  projectTrusted?: boolean
}

/**
 * A real Pi session in a temp directory, driven by a scripted faux model.
 * The Pi agent dir is the same empty temp dir, so personal config never leaks into tests.
 */
export async function createPiHarness({
  extensions,
  responses,
  files = {},
  settings,
  disabledBuiltinExtensions = ["mcp", "codemode", "tool_search"],
  projectTrusted = true,
}: HarnessOptions) {
  const dir = await mkdtemp(join(tmpdir(), "epicy-"))
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR
  process.env.PI_CODING_AGENT_DIR = dir

  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, name)), { recursive: true })
    await writeFile(join(dir, name), content)
  }

  // Record every context the model receives, so tests can assert on the provider input.
  const contexts: Context[] = []
  const faux = fauxProvider()
  faux.setResponses(
    responses.map((step): Factory => (context, options, state, model) => {
      contexts.push(structuredClone(context))
      return typeof step === "function" ? step(context, options, state, model) : step
    }),
  )

  // EPICY_TEST_SHELL_PATH: a working bash for machines where the default one is broken (Windows).
  const shellPath = process.env.EPICY_TEST_SHELL_PATH
  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false },
    ...(shellPath ? { shellPath } : {}),
    ...settings,
  })
  settingsManager.setProjectTrusted(projectTrusted)
  const resourceLoader = new DefaultResourceLoader({
    cwd: dir,
    agentDir: dir,
    settingsManager,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    disabledBuiltinExtensions,
    extensionFactories: extensions,
  })
  await resourceLoader.reload()

  const modelRuntime = await ModelRuntime.create({
    authPath: join(dir, "auth.json"),
    modelsPath: null,
    refreshOnCreate: false,
  })
  modelRuntime.registerNativeProvider(faux.provider)
  await modelRuntime.setRuntimeApiKey("faux", "test")

  const { session } = await createAgentSession({
    cwd: dir,
    agentDir: dir,
    model: faux.getModel(),
    modelRuntime,
    resourceLoader,
    settingsManager,
    sessionManager: SessionManager.inMemory(dir),
    thinkingLevel: "off",
  })
  // SDK sessions only fire session_start once extensions are bound. Extension errors are collected
  // so tests can assert that a plugin never threw.
  const errors: unknown[] = []
  await session.bindExtensions({ onError: (error) => errors.push(error) })

  return {
    session,
    faux,
    dir,
    contexts,
    errors,
    async dispose() {
      session.dispose()
      if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR
      else process.env.PI_CODING_AGENT_DIR = previousAgentDir
      // Windows releases a killed process's handles on its cwd a moment later: retry on EBUSY.
      await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    },
  }
}

/**
 * Files for plugin settings: `{ plugin: settings }` (or a JSON string of `{ plugins: {...} }`)
 * becomes `epicy/<plugin>.json`, one file per plugin, in the harness' agent dir.
 */
export function pluginConfig(
  input: string | { plugins: Record<string, unknown> },
): Record<string, string> {
  const { plugins } = typeof input === "string" ? JSON.parse(input) : input
  return Object.fromEntries(
    Object.entries(plugins).map(([name, settings]) => [
      `epicy/${name}.json`,
      JSON.stringify(settings),
    ]),
  )
}

export type PiHarness = Awaited<ReturnType<typeof createPiHarness>>

// Fields that differ between two runs for reasons unrelated to any extension.
const VOLATILE = new Set(["timestamp", "id", "responseId", "usage", "durationMs", "api"])

/**
 * The model input of a harness with run-specific noise removed (temp dir, ids, timings), so two
 * runs can be compared to prove an extension does not change what the model receives.
 */
export function comparableContexts(h: PiHarness): unknown {
  const strip = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(strip)
    if (typeof value === "string") return value.replaceAll(h.dir.replaceAll("\\", "/"), "<dir>")
    if (value === null || typeof value !== "object") return value
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !VOLATILE.has(key))
        .map(([key, item]) => [key, strip(item)]),
    )
  }
  return strip(h.contexts)
}
