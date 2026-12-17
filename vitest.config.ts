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
  test: {
    projects,
    allowOnly: false,
    passWithNoTests: false,
    // `pnpm coverage`. Floors are the measured values minus ~2 points: they only stop regressions.
    // Raise them when tests are added; never lower them to make a change pass.
    coverage: {
      provider: "v8",
      reporter: ["text-summary", "text"],
      include: ["packages/*/src/**/*.ts", "libs/*/src/**/*.ts"],
      exclude: ["libs/testing/src/**"], // test-only helper
      thresholds: {
        "packages/*/src/domain/**": { statements: 97, branches: 95, functions: 98, lines: 97 },
        "packages/*/src/adapters/**": { statements: 83, branches: 75, functions: 65, lines: 90 },
        "packages/*/src/*.ts": { statements: 79, branches: 68, functions: 77, lines: 85 },
        "libs/*/src/**": { statements: 94, branches: 93, functions: 98, lines: 98 },
      },
    },
  },
})
