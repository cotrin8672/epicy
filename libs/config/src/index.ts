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

export type ConfigResult<T> = { config: T | undefined; diagnostics: string[] }

/**
 * Pure part of loadConfig. Each layer is one parsed `<plugin>.json`, lowest priority first.
 * A file holds the plugin's settings at the top level plus an optional `profiles` object keyed by
 * `provider/model`; defaults < files in order < model profiles of those files in order.
 */
export function resolveConfig<S extends TObject>(
  name: string,
  schema: S,
  defaults: Static<S>,
  layers: unknown[],
  modelKey?: string,
): ConfigResult<Static<S>> {
  const diagnostics: string[] = []
  let value: unknown = defaults

  const settingsOf = (layer: unknown): JsonObject => {
    if (!isObject(layer)) throw new Error("expected an object")
    const { profiles: _profiles, ...settings } = layer
    for (const key of Object.keys(settings)) {
      if (!Object.hasOwn(schema.properties, key))
        diagnostics.push(`epicy/${name}.json: unknown key "${key}"`)
    }
    return settings
  }

  try {
    for (const layer of layers) value = merge(value, settingsOf(layer))
    if (modelKey !== undefined) {
      for (const layer of layers) {
        const profiles = (layer as JsonObject).profiles
        if (profiles === undefined) continue
        if (!isObject(profiles)) throw new Error("profiles must be an object")
        const profile = Object.hasOwn(profiles, modelKey) ? profiles[modelKey] : undefined
        if (profile !== undefined) value = merge(value, settingsOf(profile))
      }
    }
    if (Value.Check(schema, value)) return { config: value, diagnostics }
  } catch {
    // A malformed file disables the plugin below, like a schema violation.
  }
  diagnostics.push(`epicy/${name}.json: invalid configuration, plugin disabled`)
  return { config: undefined, diagnostics }
}

/** `~/.pi/agent/epicy/<plugin>.json`: the user's settings for one plugin. */
export function userConfigPath(name: string): string {
  return join(getAgentDir(), "epicy", `${name}.json`)
}

function readJson(path: string): JsonObject | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"))
    if (!isObject(value)) throw new Error(`${path}: expected a JSON object`)
    return value
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
    throw error
  }
}

/** The user's file for a plugin, `undefined` when it does not exist. Throws when it is invalid. */
export function readUserConfig(name: string): JsonObject | undefined {
  return readJson(userConfigPath(name))
}

/**
 * Reads `~/.pi/agent/epicy/<plugin>.json` and, for trusted projects, `.pi/epicy/<plugin>.json`.
 * `userOnly`: ignore the project file. For permission-like plugins (guard, web, subagents), so a
 * project can never widen what the user allowed (plan ch.02).
 */
export function loadConfig<S extends TObject>(
  ctx: Pick<ExtensionContext, "cwd" | "model" | "isProjectTrusted">,
  name: string,
  schema: S,
  defaults: Static<S>,
  options: { userOnly?: boolean } = {},
): ConfigResult<Static<S>> {
  try {
    const layers: JsonObject[] = []
    const user = readUserConfig(name)
    if (user) layers.push(user)
    if (!options.userOnly && ctx.isProjectTrusted()) {
      const project = readJson(join(ctx.cwd, ".pi", "epicy", `${name}.json`))
      if (project) layers.push(project)
    }
    const modelKey = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined
    return resolveConfig(name, schema, defaults, layers, modelKey)
  } catch (error) {
    return {
      config: undefined,
      diagnostics: [`epicy/${name}.json: ${String(error)}, plugin disabled`],
    }
  }
}
