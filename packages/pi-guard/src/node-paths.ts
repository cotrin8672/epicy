import { realpathSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { containsPath, type Paths } from "./domain/paths.ts"

/** Resolve the nearest existing ancestor through the filesystem, then append the missing tail. */
function realpathOfNearestAncestor(absolute: string): string {
  const tail: string[] = []
  let current = absolute
  for (;;) {
    try {
      return join(realpathSync(current), ...tail.reverse())
    } catch {
      const parent = dirname(current)
      if (parent === current) return absolute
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
