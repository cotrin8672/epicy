// Packs every packages/pi-* and checks the tarball the way npm users will receive it (plan ch.15).
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { basename, join, resolve } from "node:path"

const artifacts = resolve("artifacts")
// The pnpm running this script; a bare "pnpm" on PATH may be another version.
const pnpm = process.env.npm_execpath ?? "pnpm"
const forbidden = /@internal\/|workspace:|catalog:/
const isHost = (name: string) => name.startsWith("@earendil-works/") || name === "typebox"

rmSync(artifacts, { recursive: true, force: true })
mkdirSync(artifacts)

const names = readdirSync("packages").filter((name) => name.startsWith("pi-"))
assert(names.length > 0, "no packages found")

for (const name of names) {
  execFileSync(pnpm, ["pack", "--pack-destination", artifacts], {
    cwd: join("packages", name),
    stdio: "ignore",
  })
  const tarball = readdirSync(artifacts).find((file) => file.startsWith(`epicy-${name}-`))
  assert(tarball, `${name}: tarball not created`)

  const temp = mkdtempSync(join(artifacts, "inspect-"))
  // Relative paths: GNU tar (Git for Windows) misreads "C:\..." as a remote host.
  execFileSync("tar", ["-xzf", tarball, "-C", basename(temp)], { cwd: artifacts })
  const root = join(temp, "package")
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))

  assert.equal(pkg.name, `@epicy/${name}`)
  assert.equal(pkg.type, "module")
  assert.equal(pkg.license, "MIT")
  assert.equal(pkg.publishConfig?.access, "public")
  assert.equal(pkg.repository?.directory, `packages/${name}`)
  assert(pkg.keywords?.includes("pi-package"), `${name}: missing pi-package keyword`)
  for (const file of ["README.md", "CHANGELOG.md", "LICENSE", ...pkg.pi.extensions]) {
    assert(existsSync(join(root, file)), `${name}: missing ${file}`)
  }

  // devDependencies are not installed for users, so only runtime-relevant fields are checked.
  for (const [dep, range] of Object.entries<string>(pkg.dependencies ?? {})) {
    assert(!isHost(dep), `${name}: host package ${dep} must be a peerDependency`)
    assert.doesNotMatch(`${dep}@${range}`, forbidden, `${name}: private dependency ${dep}`)
  }
  for (const [dep, range] of Object.entries<string>(pkg.peerDependencies ?? {})) {
    assert(isHost(dep) && range === "*", `${name}: unexpected peerDependency ${dep}@${range}`)
  }
  for (const file of readdirSync(join(root, "dist"), { recursive: true, encoding: "utf8" })) {
    const path = join(root, "dist", file)
    if (file.endsWith(".js"))
      assert.doesNotMatch(readFileSync(path, "utf8"), forbidden, `${name}: ${file}`)
  }

  // Lint the extracted tarball itself instead of letting publint pack again.
  execFileSync(pnpm, ["exec", "publint", "--pack", "false", root], { stdio: "inherit" })
  rmSync(temp, { recursive: true, force: true })
  console.log(`ok ${tarball}`)
}
