import { readFileSync } from "node:fs"
import { join } from "node:path"
import { getAgentDir, type ExtensionContext } from "@earendil-works/pi-coding-agent"
import type { Static, TObject } from "typebox"
import { Value } from "typebox/value"

type JsonObject = Record<string, unknown>

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** Objects merge recursively; every other value, including arrays, replaces. */
export function merge(base: unknown, override: unknown): unknown {
  if (!isObject(base) || !isObject(override)) return override
  const result: JsonObject = { ...base }
  for (const [key, value] of Object.entries(override)) {
    // defineProperty keeps a JSON key named "__proto__" as plain data instead of a prototype change.
    Object.defineProperty(result, key, {
      value: merge(Object.hasOwn(base, key) ? base[key] : undefined, value),
      enumerable: true,
      configurable: true,
      writable: true,
    })
  }
  return result
}

function get(container: unknown, key: string): unknown {
  if (container === undefined) return undefined
  if (!isObject(container)) throw new Error("expected an object")
  return Object.hasOwn(container, key) ? container[key] : undefined
}

export type ConfigResult<T> = { config: T | undefined; diagnostics: string[] }

/** Pure part of loadConfig: layers are already-parsed harness.json files, lowest priority first. */
export function resolveConfig<S extends TObject>(
  name: string,
  schema: S,
  defaults: Static<S>,
  layers: JsonObject[],
  modelKey?: string,
): ConfigResult<Static<S>> {
  const diagnostics: string[] = []
  let value: unknown = defaults

  const apply = (section: unknown) => {
    if (section === undefined) return
    if (!isObject(section)) throw new Error("expected an object")
    for (const key of Object.keys(section)) {
      if (!Object.hasOwn(schema.properties, key))
        diagnostics.push(`plugins.${name}: unknown key "${key}"`)
    }
    value = merge(value, section)
  }

  try {
    for (const layer of layers) apply(get(layer.plugins, name))
    if (modelKey !== undefined) {
      for (const layer of layers) apply(get(get(layer.profiles, modelKey), name))
    }
    if (Value.Check(schema, value)) return { config: value, diagnostics }
  } catch {
    // A malformed section disables the plugin below, like a schema violation.
  }
  diagnostics.push(`plugins.${name}: invalid configuration, plugin disabled`)
  return { config: undefined, diagnostics }
}

function readJson(path: string): JsonObject {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"))
    if (!isObject(value)) throw new Error(`${path}: expected a JSON object`)
    return value
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}
    throw error
  }
}

/**
 * Reads ~/.pi/agent/harness.json and, for trusted projects, .pi/harness.json.
 * `userOnly`: ignore the project file. For permission-like sections (guard, web), so a project can
 * never widen what the user allowed (plan ch.02).
 */
export function loadConfig<S extends TObject>(
  ctx: Pick<ExtensionContext, "cwd" | "model" | "isProjectTrusted">,
  name: string,
  schema: S,
  defaults: Static<S>,
  options: { userOnly?: boolean } = {},
): ConfigResult<Static<S>> {
  try {
    const layers = [readJson(join(getAgentDir(), "harness.json"))]
    if (!options.userOnly && ctx.isProjectTrusted())
      layers.push(readJson(join(ctx.cwd, ".pi", "harness.json")))
    const modelKey = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined
    return resolveConfig(name, schema, defaults, layers, modelKey)
  } catch (error) {
    return {
      config: undefined,
      diagnostics: [`plugins.${name}: ${String(error)}, plugin disabled`],
    }
  }
}
