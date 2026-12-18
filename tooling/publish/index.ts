// Publishes every packed tarball whose version is not on npm yet (plan ch.15). Safe to re-run:
// already published versions are skipped, so a failure half-way is resumed by running it again.
// Runs in the Release workflow; authentication is npm trusted publishing (GitHub OIDC), no token.
import { execFileSync } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

/** The version if npm has it, undefined on a 404. Any other npm failure stops the release. */
function publishedVersion(spec: string): string | undefined {
  try {
    return (
      execFileSync("npm", ["view", spec, "version"], { encoding: "utf8", stdio: "pipe" }).trim() ||
      undefined
    )
  } catch (error) {
    if (String((error as { stderr?: unknown }).stderr).includes("E404")) return undefined
    throw error
  }
}

for (const dir of readdirSync("packages")) {
  const { name, version } = JSON.parse(readFileSync(join("packages", dir, "package.json"), "utf8"))
  if (publishedVersion(`${name}@${version}`) === version) {
    console.log(`skip ${name}@${version} (already on npm)`)
    continue
  }
  console.log(`publish ${name}@${version}`)
  // "./" is required: npm reads "artifacts/x.tgz" as a GitHub "user/repo" shorthand.
  const tarball = `./artifacts/epicy-${dir}-${version}.tgz`
  try {
    execFileSync("npm", ["publish", tarball, "--access", "public", "--ignore-scripts"], {
      stdio: ["ignore", "inherit", "pipe"],
      encoding: "utf8",
    })
  } catch (error) {
    const stderr = String((error as { stderr?: unknown }).stderr)
    process.stderr.write(stderr)
    // `npm view` reads a lagging CDN, so a version published moments ago can look missing.
    // npm also answers E409 "previously staged" while it is still processing a fresh publish.
    if (!/cannot publish over (the )?previously (published|staged) version/i.test(stderr))
      throw error
    console.log(`skip ${name}@${version} (already on npm)`)
  }
}
