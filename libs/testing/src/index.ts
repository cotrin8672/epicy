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

  const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, ...settings })
  const resourceLoader = new DefaultResourceLoader({
    cwd: dir,
    agentDir: dir,
    settingsManager,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    disabledBuiltinExtensions: ["mcp", "codemode", "tool_search"],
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
      await rm(dir, { recursive: true, force: true })
    },
  }
}

export type PiHarness = Awaited<ReturnType<typeof createPiHarness>>
