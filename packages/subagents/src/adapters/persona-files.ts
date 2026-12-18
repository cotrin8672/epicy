import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { parsePersonaFile, type PersonaDef, type PersonaOrigin } from "../domain/personas.ts"

function readDir(
  dir: string,
  origin: PersonaOrigin,
  into: Record<string, PersonaDef>,
  notes: string[],
) {
  let names: string[]
  try {
    names = readdirSync(dir).filter((file) => file.endsWith(".md"))
  } catch {
    return // no directory: no custom personas of this origin
  }
  for (const file of names.sort()) {
    const name = file.slice(0, -3)
    try {
      const parsed = parsePersonaFile(name, readFileSync(join(dir, file), "utf8"), origin)
      if ("error" in parsed) notes.push(`persona ${join(dir, file)}: ${parsed.error}`)
      else into[name] = parsed
    } catch (error) {
      notes.push(`persona ${join(dir, file)}: ${String(error)}`)
    }
  }
}

/**
 * Custom personas: `~/.pi/agent/epicy/personas/<name>.md`, and `.pi/epicy/personas/<name>.md` of a
 * trusted project, which wins on the same name. Invalid files are reported and skipped.
 */
export function loadPersonaFiles(options: { userDir: string; projectDir?: string | undefined }): {
  personas: Record<string, PersonaDef>
  diagnostics: string[]
} {
  const personas: Record<string, PersonaDef> = {}
  const diagnostics: string[] = []
  readDir(options.userDir, "user", personas, diagnostics)
  if (options.projectDir) readDir(options.projectDir, "project", personas, diagnostics)
  return { personas, diagnostics }
}
