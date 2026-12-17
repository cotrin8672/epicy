import { readdirSync } from "node:fs"
import { defineConfig } from "vitest/config"

// One vitest project per package or lib, named after its directory: `vitest run --project pi-meter`.
const projects = ["packages", "libs"].flatMap((parent) =>
  readdirSync(parent, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => ({
      test: {
        name,
        include: [`${parent}/${name}/test/**/*.test.ts`],
        setupFiles: ["./tooling/test-setup.ts"],
        allowOnly: false,
      },
    })),
)

export default defineConfig({
  test: { projects, allowOnly: false, passWithNoTests: false },
})
