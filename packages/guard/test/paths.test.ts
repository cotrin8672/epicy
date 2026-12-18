import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { containsPath } from "../src/domain/paths.ts"
import { createNodePaths } from "../src/node-paths.ts"

describe("containsPath", () => {
  it.each([
    ["/work", "/work", false, true],
    ["/work", "/work/a.ts", false, true],
    ["/work/", "/work/a.ts", false, true],
    ["/work", "/work2/a.ts", false, false],
    ["C:\\work", "C:\\work\\a.ts", true, true],
    ["c:/work", "C:\\Work\\a.ts", true, true],
    ["/Work", "/work/a.ts", false, false],
  ])("%s contains %s (case-insensitive %s) => %s", (parent, child, ci, expected) => {
    expect(containsPath(parent, child, ci)).toBe(expected)
  })
})

describe("createNodePaths", () => {
  const dirs: string[] = []
  const tempDir = () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "epicy-guard-")))
    dirs.push(dir)
    return dir
  }
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it("resolves a new file through its nearest existing ancestor", () => {
    const dir = tempDir()
    expect(createNodePaths().resolve("a/b/c.txt", dir)).toBe(join(dir, "a", "b", "c.txt"))
  })

  it("resolves .. against the working directory", () => {
    const dir = tempDir()
    const paths = createNodePaths()
    const target = paths.resolve("../outside.txt", join(dir, "sub"))
    expect(target).toBe(join(dir, "outside.txt"))
    expect(paths.contains(join(dir, "sub"), target)).toBe(false)
  })

  it("follows a directory link to its real target before the containment check", () => {
    const workspace = tempDir()
    const outside = tempDir()
    writeFileSync(join(outside, "secret.txt"), "x")
    // A junction needs no admin rights on Windows; other platforms ignore the type.
    symlinkSync(outside, join(workspace, "link"), "junction")

    const paths = createNodePaths()
    const target = paths.resolve("link/secret.txt", workspace)
    expect(target).toBe(join(outside, "secret.txt"))
    expect(paths.contains(workspace, target)).toBe(false)
  })
})

describe("Pi's path aliases (regression: @.env must not slip past the guard)", () => {
  const paths = createNodePaths()
  it.each([
    ["@.env", "/work/.env"],
    ["@src/a.ts", "/work/src/a.ts"],
  ])("%s resolves like Pi's tools: %s", (input, expected) => {
    expect(paths.resolve(input, "/work").replaceAll("\\", "/")).toMatch(new RegExp(`${expected}$`))
  })
  it("expands ~ to the home directory", () => {
    expect(paths.resolve("~/x.txt", "/work")).toBe(join(realpathSync(homedir()), "x.txt"))
  })
})

describe("dangling links (a write through them could land anywhere)", () => {
  it("refuses to resolve a path through a link whose target does not exist", () => {
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), "epicy-guard-")))
    try {
      // A junction needs no admin rights on Windows; elsewhere the type is ignored.
      symlinkSync(
        join(workspace, "..", "epicy-missing-target"),
        join(workspace, "link"),
        "junction",
      )
      expect(() => createNodePaths().resolve("link/x.txt", workspace)).toThrow(/ENOENT/)
    } finally {
      rmSync(workspace, { recursive: true, force: true })
    }
  })
})
