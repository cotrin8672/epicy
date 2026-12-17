import { realpathSync } from "node:fs"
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
      tail.push(basename(current))
      current = parent
    }
  }
}

export function createNodePaths(): Paths {
  const caseInsensitive = process.platform === "win32"
  return {
    resolve: (input, cwd) => realpathOfNearestAncestor(resolve(cwd, input)),
    contains: (parent, child) => containsPath(parent, child, caseInsensitive),
  }
}
