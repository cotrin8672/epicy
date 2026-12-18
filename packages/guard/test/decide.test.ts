import { posix } from "node:path"
import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import {
  type DecideRequest,
  decide,
  isDestructiveCommand,
  isSensitivePath,
  type Verdict,
} from "../src/domain/decide.ts"
import { containsPath, type Paths } from "../src/domain/paths.ts"

const paths: Paths = {
  resolve: (input, cwd) => posix.resolve(cwd, input),
  contains: (parent, child) => containsPath(parent, child, false),
}
const base: DecideRequest = {
  tool: "read",
  input: {},
  mode: "trusted",
  cwd: "/work",
  roots: ["/work"],
  readOnlyHint: false,
  allowTools: [],
  paths,
}
const verdicts = (over: Partial<DecideRequest>) => [
  decide({ ...base, ...over, mode: "trusted" }).verdict,
  decide({ ...base, ...over, mode: "restricted" }).verdict,
]

// [case, request, trusted, restricted] — expected values written from plan ch.05's table.
const table: [string, Partial<DecideRequest>, Verdict, Verdict][] = [
  ["read inside", { tool: "read", input: { path: "src/a.ts" } }, "allow", "allow"],
  [
    "read with .. staying inside",
    { tool: "read", input: { path: "src/../a.ts" } },
    "allow",
    "allow",
  ],
  ["read outside", { tool: "read", input: { path: "/etc/passwd" } }, "ask", "deny"],
  ["read escaping with ..", { tool: "read", input: { path: "../x.txt" } }, "ask", "deny"],
  ["read .env", { tool: "read", input: { path: ".env" } }, "ask", "deny"],
  ["read .env.local", { tool: "read", input: { path: "cfg/.env.local" } }, "ask", "deny"],
  ["read .ssh/config", { tool: "read", input: { path: ".ssh/config" } }, "ask", "deny"],
  ["read .git internals", { tool: "read", input: { path: ".git/config" } }, "ask", "deny"],
  ["read *.key", { tool: "read", input: { path: "keys/server.key" } }, "ask", "deny"],
  ["read *.pem", { tool: "read", input: { path: "certs/ca.pem" } }, "ask", "deny"],
  ["read id_rsa", { tool: "read", input: { path: "backup/id_rsa" } }, "ask", "deny"],
  ["write inside", { tool: "write", input: { path: "src/new.ts" } }, "allow", "allow"],
  ["write outside", { tool: "write", input: { path: "/tmp/out.txt" } }, "ask", "deny"],
  ["edit .git internals", { tool: "edit", input: { path: ".git/HEAD" } }, "ask", "deny"],
  ["apply_patch without a path", { tool: "apply_patch", input: {} }, "ask", "deny"],
  ["ls defaults to cwd", { tool: "ls", input: {} }, "allow", "allow"],
  ["grep outside", { tool: "grep", input: { pattern: "x", path: "/etc" } }, "ask", "deny"],
  ["search inside", { tool: "search", input: { path: "src" } }, "allow", "allow"],
  [
    "read in an extra root",
    { tool: "read", input: { path: "/shared/a.ts" }, roots: ["/work", "/shared"] },
    "allow",
    "allow",
  ],
  ["plain bash", { tool: "bash", input: { command: "ls -la" } }, "allow", "deny"],
  ["destructive bash", { tool: "bash", input: { command: "rm -rf build" } }, "ask", "deny"],
  ["unknown tool", { tool: "mcp__docs__search" }, "ask", "deny"],
  [
    "unknown tool with readOnlyHint (unverified: trusted only)",
    { tool: "mcp__docs__search", readOnlyHint: true },
    "allow",
    "deny",
  ],
  [
    "allowTools never overrides path rules",
    { tool: "read", input: { path: ".env" }, allowTools: ["read"] },
    "ask",
    "deny",
  ],
  ["tool in allowTools", { tool: "mcp__x", allowTools: ["mcp__x"] }, "allow", "allow"],
]

describe("decide", () => {
  it.each(table)("%s", (_name, request, trusted, restricted) => {
    expect(verdicts(request)).toEqual([trusted, restricted])
  })

  it("never echoes the path in the reason", async () => {
    expect(decide({ ...base, tool: "write", input: { path: "/secret/.env" } }).reason).toBe(
      "sensitive path",
    )
    expect(decide({ ...base, input: { path: "../x" } }).reason).toBe("read outside allowed roots")
  })
})

describe("isSensitivePath / isDestructiveCommand", () => {
  it.each([
    "/w/.env",
    "/w/.env.prod",
    "/w/.ssh/config",
    "/w/.git/HEAD",
    "C:\\Users\\me\\.ssh\\id_rsa",
  ])("%s is sensitive", (path) => expect(isSensitivePath(path)).toBe(true))
  it.each(["/w/a.ts", "/w/.gitignore", "/w/src/keys.ts", "/w/format.pem.md"])(
    "%s is not sensitive",
    (path) => expect(isSensitivePath(path)).toBe(false),
  )
  it.each([
    "rm -rf build",
    "rm -fr x",
    "git push --force origin main",
    "git reset --hard HEAD~1",
    "mkfs.ext4 /dev/sda1",
    "format c:",
    "del /s /q build",
  ])("%s is destructive", (command) => expect(isDestructiveCommand(command)).toBe(true))
  it.each([
    "ls -la",
    "rm file.txt",
    "git push origin main",
    "git reset --soft HEAD~1",
    "npm run format",
  ])("%s is not destructive", (command) => expect(isDestructiveCommand(command)).toBe(false))
})

const RANK: Record<Verdict, number> = { allow: 0, ask: 1, deny: 2 }
const anyTool = fc.constantFrom(
  "read",
  "write",
  "edit",
  "apply_patch",
  "grep",
  "ls",
  "search",
  "bash",
  "mcp__x",
)
const anyPath = fc.option(
  fc.constantFrom(
    "a.txt",
    ".env",
    "../out.txt",
    "/etc/passwd",
    ".git/config",
    "/work/src/c.ts",
    "deep/../../x",
  ),
  { nil: undefined },
)

describe("decide properties", () => {
  it("restricted is never more permissive than trusted", async () => {
    await fc.assert(
      fc.property(
        anyTool,
        anyPath,
        fc.boolean(),
        fc.constantFrom("ls", "rm -rf /"),
        (tool, path, hint, command) => {
          const request = {
            tool,
            input: path === undefined ? { command } : { path, command },
            readOnlyHint: hint,
          }
          const [trusted, restricted] = verdicts(request)
          expect(RANK[restricted!]).toBeGreaterThanOrEqual(RANK[trusted!])
        },
      ),
    )
  })

  it("a path that climbs out with .. is never allowed", async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom("read", "write", "edit", "grep", "ls"),
        fc.integer({ min: 3, max: 6 }),
        fc.stringMatching(/^[a-z][a-z0-9_-]{0,8}$/),
        (tool, ups, name) => {
          const path = [...Array<string>(ups).fill(".."), name].join("/")
          const request = {
            tool,
            input: { path },
            cwd: "/work/src/deep",
            roots: ["/work/src/deep"],
          }
          expect(verdicts(request)).not.toContain("allow")
        },
      ),
    )
  })
})

// Rows for the built-in tool names and input shapes (plan ch.05) and DecideRequest's doc comments.
const addedRows: [string, Partial<DecideRequest>, Verdict, Verdict][] = [
  // DecideRequest.roots: "An empty list means `[cwd]`".
  [
    "read inside with roots: []",
    { tool: "read", input: { path: "src/a.ts" }, roots: [] },
    "allow",
    "allow",
  ],
  ["grep inside", { tool: "grep", input: { pattern: "x", path: "src" } }, "allow", "allow"],
  ["find inside", { tool: "find", input: { path: "src" } }, "allow", "allow"],
  ["edit inside", { tool: "edit", input: { path: "src/a.ts" } }, "allow", "allow"],
  ["apply_patch inside", { tool: "apply_patch", input: { path: "src/a.ts" } }, "allow", "allow"],
  ["write with file_path", { tool: "write", input: { file_path: "src/a.ts" } }, "allow", "allow"],
  // An empty path names no target: a write has nowhere to go, so trusted mode must ask.
  ["write with an empty path", { tool: "write", input: { path: "" } }, "ask", "deny"],
  ["plain powershell", { tool: "powershell", input: { command: "ls" } }, "allow", "deny"],
  [
    "bash with a non-string command",
    { tool: "bash", input: { command: ["rm -rf /"] } },
    "allow",
    "deny",
  ],
]

describe("decide: built-in tool names and input shapes", () => {
  it.each(addedRows)("%s", (_name, request, trusted, restricted) => {
    expect(verdicts(request)).toEqual([trusted, restricted])
  })
})

describe("isSensitivePath / isDestructiveCommand: spacing and flag order", () => {
  it.each(["/w/.env/", "/w/id_rsa.bak"])("%s is sensitive", (path) =>
    expect(isSensitivePath(path)).toBe(true),
  )

  it.each([
    "rm  -rf build",
    "rm  -fr build",
    "rm -vrf build",
    "rm -rvf build",
    "rm -vfr build",
    "rm -fvr build",
    "git push  --force origin main",
    "git push origin main --force",
    "git  reset --hard HEAD~1",
    "git reset  --hard HEAD~1",
    "mkfs -t ext4 /dev/sda1",
    "format  c:",
    "del  /s /q build",
    "del /qs build",
  ])("%s is destructive", (command) => expect(isDestructiveCommand(command)).toBe(true))
})
