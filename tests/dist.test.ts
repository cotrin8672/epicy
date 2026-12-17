import { readdirSync } from "node:fs"
import { pathToFileURL } from "node:url"
import { fauxAssistantMessage } from "@earendil-works/pi-ai/compat"
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent"
import { createPiHarness } from "@internal/testing"
import { expect, it } from "vitest"

// Runs after `pnpm -r run build`: the bundled dist (what npm users get) must load in a real Pi.
const packages = readdirSync("packages").filter((name) => name.startsWith("pi-"))

it.each(packages)("%s/dist/index.js loads in a real Pi session", async (name) => {
  const module = (await import(pathToFileURL(`packages/${name}/dist/index.js`).href)) as {
    default: ExtensionFactory
  }
  expect(typeof module.default).toBe("function")
  const h = await createPiHarness({
    extensions: [module.default],
    responses: [fauxAssistantMessage("done")],
  })
  try {
    await h.session.prompt("go")
    expect(h.errors).toEqual([])
  } finally {
    await h.dispose()
  }
})
