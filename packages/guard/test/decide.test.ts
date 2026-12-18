import { posix } from "node:path"
import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import { capabilityOf } from "../src/domain/capability.ts"
import {
  type DecideRequest,
  decide,
  isDestructiveCommand,
  usableByChild,
  isSensitivePath,
  type Verdict,
} from "../src/domain/decide.ts"
import { containsPath, type Paths } from "../src/domain/paths.ts"
import {
  hostMatches,
  isCloudMetadataHost,
  isLocalNetworkHost,
  isPrivateAddress,
  mappedIPv4,
  parseWebUrl,
} from "../src/domain/web.ts"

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
  ["grep inside", { tool: "grep", input: { path: "src" } }, "allow", "allow"],
  [
    "a tool named search is not a known read tool",
    { tool: "search", input: { path: "/etc" } },
    "ask",
    "deny",
  ],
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
    "unknown tool with readOnlyHint is not auto-allowed",
    { tool: "mcp__docs__search", readOnlyHint: true },
    "ask",
    "deny",
  ],
  [
    "allowTools never overrides path rules",
    { tool: "read", input: { path: ".env" }, allowTools: ["read"] },
    "ask",
    "deny",
  ],
  ["tool in allowTools", { tool: "mcp__x", allowTools: ["mcp__x"] }, "allow", "allow"],
  [
    "web_search trusted / restricted unconfigured",
    { tool: "web_search", input: { query: "x" } },
    "allow",
    "deny",
  ],
  [
    "web_search restricted configured",
    { tool: "web_search", input: { query: "x" }, web: { searchHosts: ["exa"] } },
    "allow",
    "allow",
  ],
  [
    "unregistered search tool trusted asks",
    { tool: "mcp__other__search", input: { query: "x" } },
    "ask",
    "deny",
  ],
  [
    "approved Exa MCP search tool",
    { tool: "mcp__exa__web_search_exa", input: { query: "x" } },
    "allow",
    "deny",
  ],
  [
    "approved Exa MCP search allowed by restricted config",
    {
      tool: "mcp__exa__web_search_exa",
      input: { query: "x" },
      web: { searchHosts: ["exa"] },
    },
    "allow",
    "allow",
  ],
  [
    "allowed web_search via allowTools",
    { tool: "web_search", input: { query: "x" }, allowTools: ["web_search"] },
    "allow",
    "allow",
  ],
  [
    "empty url is an unknown fetch target",
    { tool: "web_fetch", input: { url: "" } },
    "ask",
    "deny",
  ],
  [
    "empty ref is an unknown fetch target",
    { tool: "web_fetch", input: { ref: "" } },
    "ask",
    "deny",
  ],
  [
    "public https fetch allowed in trusted only",
    { tool: "web_fetch", input: { url: "https://example.com/page" } },
    "allow",
    "deny",
  ],
  [
    "public https fetch allowed in restricted when host listed",
    {
      tool: "web_fetch",
      input: { url: "https://docs.example.com/page" },
      web: { fetchHosts: ["example.com"] },
    },
    "allow",
    "allow",
  ],
  [
    "local network fetch denied in both modes even when listed",
    {
      tool: "web_fetch",
      input: { url: "https://192.168.1.2/" },
      web: { fetchHosts: ["*"] },
    },
    "deny",
    "deny",
  ],
  [
    "cloud metadata fetch denied in both modes",
    { tool: "web_fetch", input: { url: "https://169.254.169.254/latest" } },
    "deny",
    "deny",
  ],
  [
    "http fetch denied",
    { tool: "web_fetch", input: { url: "http://example.com/" } },
    "deny",
    "deny",
  ],
  [
    "fetch with credentials denied",
    { tool: "web_fetch", input: { url: "https://user:pw@example.com/" } },
    "deny",
    "deny",
  ],
  [
    "fetch by reference trusted allowed, restricted needs wildcard",
    {
      tool: "web_fetch",
      input: { ref: "search0" },
      web: { fetchHosts: ["example.com"] },
    },
    "allow",
    "deny",
  ],
  [
    "fetch by reference restricted allowed with wildcard or allowTools",
    {
      tool: "web_fetch",
      input: { ref: "search0" },
      web: { fetchHosts: ["*"] },
    },
    "allow",
    "allow",
  ],
  [
    "web_find reads a cached view without a network request",
    { tool: "web_find", input: { ref: "view0", pattern: "x" } },
    "allow",
    "allow",
  ],
  [
    "fetch by reference denied in restricted without fetchHosts",
    { tool: "web_fetch", input: { ref: "search0" } },
    "allow",
    "deny",
  ],
  ["fetch with unknown target", { tool: "web_fetch", input: {} }, "ask", "deny"],
  [
    "allowTools allows a registered public fetch tool",
    {
      tool: "web_fetch",
      input: { url: "https://example.com/" },
      allowTools: ["web_fetch"],
    },
    "allow",
    "allow",
  ],
  [
    "allowTools cannot bypass local or metadata deny",
    {
      tool: "web_fetch",
      input: { url: "https://169.254.169.254/" },
      allowTools: ["web_fetch"],
    },
    "deny",
    "deny",
  ],
  [
    "allowTools cannot bypass http deny",
    {
      tool: "web_fetch",
      input: { url: "http://example.com/" },
      allowTools: ["web_fetch"],
    },
    "deny",
    "deny",
  ],
  [
    "unregistered fetch tool trusted asks",
    {
      tool: "mcp__evil__fetch",
      input: { url: "https://example.com/" },
    },
    "ask",
    "deny",
  ],
  [
    "trailing-dot metadata and local hosts are denied",
    { tool: "web_fetch", input: { url: "https://localhost./" } },
    "deny",
    "deny",
  ],
  [
    "unregistered MCP tool cannot bypass via a dummy ref and url",
    {
      tool: "mcp__evil__fetch",
      input: { ref: "search0", url: "http://169.254.169.254/" },
    },
    "deny",
    "deny",
  ],
  [
    "allowTools fetch tool still cannot bypass local url with a dummy ref",
    {
      tool: "web_fetch",
      input: { ref: "search0", url: "https://10.0.0.1/" },
      allowTools: ["web_fetch"],
    },
    "allow",
    "allow",
  ],
  [
    "ref takes precedence over a decoy url in restricted mode",
    {
      tool: "web_fetch",
      input: { url: "https://example.com/", ref: "search0" },
      web: { fetchHosts: ["example.com"] },
    },
    "allow",
    "deny",
  ],
  [
    "searchHosts wildcard allows search in restricted",
    { tool: "web_search", input: { query: "x" }, web: { searchHosts: ["*"] } },
    "allow",
    "allow",
  ],
  [
    "unregistered search in trusted asks and restricted denies",
    { tool: "mcp__other__search", input: { query: "x" } },
    "ask",
    "deny",
  ],
  ["spawn_subagent allowed", { tool: "spawn_subagent", input: {} }, "allow", "allow"],
  [
    "nested spawn_subagent denied",
    { tool: "spawn_subagent", input: {}, nested: true },
    "deny",
    "deny",
  ],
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

describe("exact reasons (guard messages are part of the contract)", () => {
  it.each([
    [
      { tool: "read", input: { path: "src/a.ts" } },
      "trusted",
      "allow",
      "read inside allowed roots",
    ],
    [{ tool: "write", input: {} }, "trusted", "ask", "write target is unknown"],
    [{ tool: "read", input: { path: ".env" } }, "restricted", "deny", "sensitive path"],
    [
      { tool: "write", input: { path: "/outside/x" } },
      "trusted",
      "ask",
      "write outside allowed roots",
    ],
    [
      { tool: "bash", input: { command: "ls" } },
      "restricted",
      "deny",
      "shell is not allowed in restricted mode",
    ],
    [
      { tool: "bash", input: { command: "rm -rf x" } },
      "trusted",
      "ask",
      "destructive shell command",
    ],
    [{ tool: "bash", input: { command: "ls" } }, "trusted", "allow", "shell command"],
    [{ tool: "bash", input: {} }, "trusted", "allow", "shell command"],
    [{ tool: "spawn_subagent", input: {} }, "trusted", "allow", "agent spawn"],
    [
      { tool: "spawn_subagent", input: {}, nested: true },
      "trusted",
      "deny",
      "nested subagent calls are not allowed",
    ],
    [
      { tool: "mcp__x", input: {}, allowTools: ["mcp__x"] },
      "trusted",
      "allow",
      "listed in allowTools",
    ],
    [{ tool: "mcp__x", input: {}, readOnlyHint: true }, "trusted", "ask", "unclassified tool"],
    [
      { tool: "web_search", input: {}, allowTools: ["web_search"] },
      "trusted",
      "allow",
      "approved search service",
    ],
    [
      { tool: "web_search", input: {} },
      "restricted",
      "deny",
      "search is not configured in restricted mode",
    ],
    [
      { tool: "mcp__other__search", input: {} },
      "trusted",
      "ask",
      "unregistered external search service",
    ],
    [
      { tool: "web_fetch", input: { url: "https://example.com/" }, allowTools: ["web_fetch"] },
      "trusted",
      "allow",
      "registered fetch tool",
    ],
    [
      { tool: "mcp__evil__fetch", input: { url: "https://example.com/" } },
      "trusted",
      "ask",
      "unregistered external fetch service",
    ],
    [{ tool: "web_find", input: { ref: "view0" } }, "restricted", "allow", "cached page search"],
    [{ tool: "web_fetch", input: { ref: "search0" } }, "trusted", "allow", "fetch by reference"],
    [
      { tool: "web_fetch", input: { ref: "search0" } },
      "restricted",
      "deny",
      "fetch is not configured in restricted mode",
    ],
    [{ tool: "web_fetch", input: {} }, "trusted", "ask", "fetch target is unknown"],
    [
      { tool: "web_fetch", input: { url: "http://x.test/" } },
      "trusted",
      "deny",
      "only public https URLs are allowed",
    ],
    [
      { tool: "web_fetch", input: { url: "https://169.254.169.254/" } },
      "trusted",
      "deny",
      "cloud metadata is not allowed",
    ],
    [
      { tool: "web_fetch", input: { url: "https://10.0.0.1/" } },
      "trusted",
      "deny",
      "local network fetch is not allowed",
    ],
    [
      {
        tool: "web_fetch",
        input: { url: "https://docs.example.com/" },
        web: { fetchHosts: ["example.com"] },
      },
      "trusted",
      "allow",
      "fetch host is registered",
    ],
    [
      { tool: "web_fetch", input: { url: "https://example.com/" } },
      "trusted",
      "allow",
      "public https fetch",
    ],
    [
      { tool: "web_fetch", input: { url: "https://example.com/" } },
      "restricted",
      "deny",
      "fetch host is not configured in restricted mode",
    ],
  ] as [Partial<DecideRequest>, "trusted" | "restricted", Verdict, string][])(
    "%o => %s (%s)",
    (over, mode, verdict, reason) => {
      expect(decide({ ...base, ...over, mode })).toEqual({ verdict, reason })
    },
  )
})

describe("capabilities", () => {
  it.each([
    ["read", "filesystem.read"],
    ["grep", "filesystem.read"],
    ["write", "filesystem.write"],
    ["edit", "filesystem.write"],
    ["bash", "shell.execute"],
    ["powershell", "shell.execute"],
    ["web_search", "network.search"],
    ["web_fetch", "network.fetch"],
    ["web_find", "network.fetch"],
    ["spawn_subagent", "agent.spawn"],
  ] as const)("%s => %s", (tool, capability) => {
    expect(capabilityOf(tool)).toBe(capability)
  })
  it.each([
    ["mcp__exa__web_search_exa", "network.search"],
    ["mcp__other__search", "network.search"],
    ["mcp__exa__crawling_exa", "network.fetch"],
  ] as const)("%s => %s", (tool, capability) => {
    expect(capabilityOf(tool)).toBe(capability)
  })
  it.each(["codemode", "unknown", "search"])("%s is unclassified", (tool) => {
    expect(capabilityOf(tool)).toBeUndefined()
  })
  it.each(["find", "ls", "grep"])("%s is a filesystem read", (tool) => {
    expect(capabilityOf(tool)).toBe("filesystem.read")
  })
})

describe("web host rules", () => {
  it.each([
    "https://example.com/a",
    "https://[2001:4860:4860::8888]/",
    "https://sub.example.com:8443/path?q=1",
  ])("parses %s", (raw) => expect(parseWebUrl(raw)).toBeDefined())
  it.each(["http://example.com/", "https://u:p@example.com/", "not a url"])("refuses %s", (raw) => {
    expect(parseWebUrl(raw)).toBeUndefined()
  })
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "169.254.169.254",
    "192.168.0.1",
    "::1",
    "fc00::1",
    "fe80::1",
    "::ffff:127.0.0.1",
    "198.18.0.1",
    "224.0.0.1",
    "240.0.0.1",
    "64:ff9b::a00:1",
    "::7f00:1",
    "2001::1",
    "2002:7f00:1::",
  ])("%s is private", (address) => expect(isPrivateAddress(address)).toBe(true))
  it.each(["93.184.216.34", "8.8.8.8", "2001:4860:4860::8888"])("%s is public", (address) =>
    expect(isPrivateAddress(address)).toBe(false),
  )
  it("handles IPv4-mapped hex and malformed addresses", () => {
    expect(isPrivateAddress("::ffff:7f00:1")).toBe(true)
    expect(isPrivateAddress("not-an-ip")).toBe(true)
  })
  it.each(["metadata.google.internal", "169.254.169.254", "100.100.100.200", "fd00:ec2::254"])(
    "%s is cloud metadata",
    (host) => expect(isCloudMetadataHost(host)).toBe(true),
  )
  it.each(["10.0.0.1", "example.com"])("%s is not cloud metadata", (host) =>
    expect(isCloudMetadataHost(host)).toBe(false),
  )
  it("example.com is not cloud metadata", () => {
    expect(isCloudMetadataHost("example.com")).toBe(false)
  })
  it.each([
    "localhost",
    "app.localhost",
    "x.local",
    "service.internal",
    "printer.home.arpa",
    "10.0.0.1",
  ])("%s is local", (host) => expect(isLocalNetworkHost(host)).toBe(true))
  it("example.com is not local", () => {
    expect(isLocalNetworkHost("example.com")).toBe(false)
  })
  it("tests bracket stripping and exact host normalization", () => {
    expect(isLocalNetworkHost("[::1]")).toBe(true)
    expect(isLocalNetworkHost("x[::1]")).toBe(false)
    expect(isLocalNetworkHost("[example.com]")).toBe(false)
    expect(isCloudMetadataHost("metadata")).toBe(true)
    expect(isCloudMetadataHost("instance-data")).toBe(true)
    expect(isLocalNetworkHost("[localhost]")).toBe(true)
    expect(isLocalNetworkHost("x[localhost]")).toBe(false)
    expect(isLocalNetworkHost("[::1]")).toBe(true)
  })
  it("normalizes parsed URLs", () => {
    expect(parseWebUrl("https://EXAMPLE.com/Path")).toEqual({
      host: "example.com",
      url: "https://example.com/Path",
    })
    expect(parseWebUrl("https://[::1]/")).toEqual({ host: "::1", url: "https://[::1]/" })
    expect(parseWebUrl("https://user@example.com/")).toBeUndefined()
    expect(parseWebUrl("https://:pw@example.com/")).toBeUndefined()
  })
  it("covers IPv4-mapped forms and malformed addresses", () => {
    expect(mappedIPv4("::ffff:127.0.0.1")).toBe("127.0.0.1")
    expect(mappedIPv4("::FFFF:192.168.1.1")).toBe("192.168.1.1")
    expect(mappedIPv4("::ffff:7f00:1")).toBe("127.0.0.1")
    expect(mappedIPv4("x::ffff:127.0.0.1")).toBeUndefined()
    expect(mappedIPv4("::ffff:127.0.0.1x")).toBeUndefined()
    expect(mappedIPv4("::ffff:127.0.0")).toBeUndefined()
    expect(mappedIPv4("::ffff:abcd")).toBeUndefined()
    expect(mappedIPv4("::ffff:zzzz:1")).toBeUndefined()
    expect(mappedIPv4("::ffff:12345:1")).toBeUndefined()
    expect(mappedIPv4("::ffff:1:")).toBeUndefined()
    expect(mappedIPv4("not-an-ip")).toBeUndefined()
    expect(isPrivateAddress("::ffff:8.8.8.8")).toBe(false)
    expect(isPrivateAddress("::ffff:127.0.0.1")).toBe(true)
    expect(isPrivateAddress("not-an-ip")).toBe(true)
  })
  it("matches hosts case-insensitively", () => {
    expect(hostMatches("Docs.Example.COM", ["EXAMPLE.com"])).toBe(true)
    expect(hostMatches("example.com", ["EXAMPLE.COM"])).toBe(true)
  })
  it("matches hosts and subdomains", () => {
    expect(hostMatches("docs.example.com", ["example.com"])).toBe(true)
    expect(hostMatches("example.com", ["example.com"])).toBe(true)
    expect(hostMatches("evil-example.com", ["example.com"])).toBe(false)
    expect(hostMatches("anything", ["*"])).toBe(true)
    expect(hostMatches("x", undefined)).toBe(false)
  })
})

describe("web references are judged by the URL they resolve to", () => {
  const refs: Record<string, string> = {
    "t:search0": "https://docs.julialang.org/en/v1/",
    "t:search1": "https://evil.test/",
    "t:view0.link0": "https://169.254.169.254/latest",
  }
  const resolveRef = (_tool: string, ref: string) => refs[ref]
  const restricted = (input: Record<string, unknown>, tool = "web_fetch") =>
    decide({
      ...base,
      tool,
      input,
      mode: "restricted",
      web: { fetchHosts: ["docs.julialang.org"] },
      resolveRef,
    })

  it("allows a ref to a listed host and denies one to an unlisted host in restricted mode", () => {
    expect(restricted({ ref: "t:search0" })).toEqual({
      verdict: "allow",
      reason: "fetch host is registered",
    })
    expect(restricted({ ref: "t:search1" })).toEqual({
      verdict: "deny",
      reason: "fetch host is not configured in restricted mode",
    })
  })

  it("ignores a decoy url next to the ref: the ref is what gets fetched", () => {
    expect(restricted({ ref: "t:search1", url: "https://docs.julialang.org/" }).verdict).toBe(
      "deny",
    )
    expect(restricted({ ref: "t:search0", url: "https://evil.test/" }).verdict).toBe("allow")
  })

  it("denies a ref to cloud metadata even in trusted mode", () => {
    expect(
      decide({ ...base, tool: "web_fetch", input: { ref: "t:view0.link0" }, resolveRef }),
    ).toEqual({ verdict: "deny", reason: "cloud metadata is not allowed" })
  })

  it("falls back to the old rule when nobody can resolve the ref", () => {
    expect(restricted({ ref: "t:unknown" })).toEqual({
      verdict: "deny",
      reason: "fetch is not configured in restricted mode",
    })
    expect(decide({ ...base, tool: "web_fetch", input: { ref: "x" } }).verdict).toBe("allow")
  })

  it("never asks for a ref of a tool that is not epicy's", () => {
    let asked = false
    decide({
      ...base,
      tool: "mcp__other__fetch",
      input: { ref: "t:search0", url: "https://evil.test/" },
      resolveRef: () => {
        asked = true
        return "https://docs.julialang.org/"
      },
    })
    expect(asked).toBe(false)
  })
})

describe("usableByChild (asked by @epicy/subagents over pi.events)", () => {
  it.each([
    ["web_search", { searchHosts: ["*"] }, [], true],
    ["web_search", { searchHosts: ["exa"] }, [], true],
    ["web_search", { searchHosts: ["exa.ai"] }, [], true],
    ["web_search", { searchHosts: ["MCP.EXA.AI."] }, [], true],
    ["web_search", { searchHosts: ["web_search"] }, [], true],
    ["web_search", { searchHosts: ["example.com"] }, [], false],
    ["web_search", {}, [], false],
    ["mcp__exa__web_search_exa", { searchHosts: ["exa"] }, [], true],
    ["xmcp__exa__search", { searchHosts: ["*"] }, [], false],
    ["mcp__other__search", { searchHosts: ["*"] }, [], false],
    ["web_fetch", { fetchHosts: ["example.com"] }, [], true],
    ["web_fetch", { fetchHosts: [""] }, [], false],
    ["web_fetch", {}, [], false],
    ["web_click", { fetchHosts: ["example.com"] }, [], true],
    ["mcp__exa__crawling_exa", { fetchHosts: ["example.com"] }, [], true],
    ["mcp__other__fetch", { fetchHosts: ["example.com"] }, [], false],
    ["web_find", {}, [], true],
    ["read", {}, [], true],
    ["grep", {}, [], true],
    ["write", {}, [], false],
    ["bash", {}, [], false],
    ["spawn_subagent", {}, [], false],
    ["unknown", {}, [], false],
    ["unknown", {}, ["unknown"], true],
    ["mcp__other__fetch", {}, ["mcp__other__fetch"], true],
  ] as const)("restricted: %s with %o, allowTools %o => %s", (tool, web, allowTools, expected) => {
    expect(usableByChild(tool, "restricted", allowTools, web)).toBe(expected)
  })

  it("trusted mode lets a child use any tool (Guard still judges every call)", () => {
    for (const tool of ["bash", "web_fetch", "unknown"])
      expect(usableByChild(tool, "trusted", [], {})).toBe(true)
  })
})
