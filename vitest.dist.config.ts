import { defineConfig } from "vitest/config"

// `pnpm check:dist`: runs only after a build, so it is not part of `pnpm check`.
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    setupFiles: ["./tooling/test-setup.ts"],
    allowOnly: false,
    passWithNoTests: false,
  },
})
