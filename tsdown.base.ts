import { defineConfig } from "tsdown"

// Shared by every packages/pi-*/tsdown.config.ts. Internal libs are bundled, Pi's own packages never are.
export default defineConfig({
  entry: ["src/index.ts"],
  format: "esm",
  platform: "node",
  target: "node22",
  clean: true,
  dts: false,
  fixedExtension: false,
  deps: {
    alwaysBundle: [/^@internal\//],
    neverBundle: [/^@earendil-works\//, /^typebox(\/|$)/],
  },
})
