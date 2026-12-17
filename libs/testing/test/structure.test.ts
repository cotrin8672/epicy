import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, it } from "vitest"

// Test-execution audit (AGENTS.md): new code cannot land without tests of each layer.
const root = join(import.meta.dirname, "..", "..", "..")
const packages = readdirSync(join(root, "packages"))

it.each(packages)("%s has unit tests and a contract test against the real Pi runtime", (name) => {
  const tests = readdirSync(join(root, "packages", name, "test"))
  expect(
    tests.filter((file) => file.endsWith(".test.ts") && !file.endsWith(".contract.test.ts")).length,
  ).toBeGreaterThan(0)
  expect(tests.filter((file) => file.endsWith(".contract.test.ts")).length).toBeGreaterThan(0)
})

it.each(packages)("every %s domain module is imported by a test", (name) => {
  const domain = join(root, "packages", name, "src", "domain")
  if (!existsSync(domain)) return
  const testDir = join(root, "packages", name, "test")
  const testSources = readdirSync(testDir)
    .filter((file) => file.endsWith(".ts"))
    .map((file) => readFileSync(join(testDir, file), "utf8"))
    .join("\n")
  for (const module of readdirSync(domain))
    expect(testSources, `${name}/src/domain/${module}`).toContain(`/domain/${module}`)
})
