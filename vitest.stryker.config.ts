import { defineConfig } from "vitest/config"

// `pnpm mutation` (Stryker) runs only the fast unit/property tests: a contract test starts a real
// Pi session, which would cost seconds per mutant. Domain code is what gets mutated anyway.
export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts"],
    exclude: ["**/*.contract.test.ts"],
    setupFiles: ["./tooling/test-setup.ts"],
    allowOnly: false,
  },
})
