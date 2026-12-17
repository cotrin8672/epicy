import * as fc from "fast-check"

// Fixed seed: property tests are reproducible on every machine and in CI.
fc.configureGlobal({ seed: 8672, numRuns: 200 })
