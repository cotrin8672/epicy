import { lstatSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { containsPath, type Paths } from "./domain/paths.ts"

/**
 * Resolve the nearest existing ancestor through the filesystem, then append the missing tail.
 * Only "does not exist" errors move up a level; any other error (permissions, loops) throws, and
 * the caller denies the call instead of guessing.
 */
function realpathOfNearestAncestor(absolute: string): string {
  const tail: string[] = []
  let current = absolute
  for (;;) {
    try {
      return join(realpathSync(current), ...tail.reverse())
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      const parent = dirname(current)
      if ((code !== "ENOENT" && code !== "ENOTDIR") || parent === current) throw error
      // A link whose target is missing would let a write land wherever the link points: deny.
      if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) throw error
      tail.push(basename(current))
      current = parent
    }
  }
}

/**
 * Read the path the way Pi's file tools do (a leading "@" is dropped, "~" is the home directory),
 * otherwise `@.env` would look harmless here and still reach `.env`.
 */
// shortcut: Pi's other aliases (file:// URLs, unicode-space variants) are not normalized; add them if
// Pi exports its path helpers.
export function normalizeToolPath(input: string): string {
  const path = input.startsWith("@") ? input.slice(1) : input
  if (path === "~") return homedir()
  return path.startsWith("~/") || path.startsWith("~\\") ? join(homedir(), path.slice(2)) : path
}

export function createNodePaths(): Paths {
  const caseInsensitive = process.platform === "win32"
  return {
    resolve: (input, cwd) => realpathOfNearestAncestor(resolve(cwd, normalizeToolPath(input))),
    contains: (parent, child) => containsPath(parent, child, caseInsensitive),
  }
}
