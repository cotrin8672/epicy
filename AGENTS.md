# epicy — agent and contributor rules

Pi coding-agent extensions. One pnpm workspace, nine packages published separately as `@epicy/*`.
The design plan lives in `docs/plan/` (Japanese). Read the chapter for the package you touch.

## Principles

1. **KISS.** Implement the core behavior of the plan chapter, nothing more. No options, abstractions or
   "for later" code nobody asked for. A known limit gets a `// shortcut: <limit>, <when to upgrade>` comment.
2. **Readable by humans.** Prefer clear code over clever code. Well-known libraries are welcome when they
   make code easier to read (e.g. `p-limit`, `turndown`). Never add a dependency for a few obvious lines.
3. **Correctness is proven by deterministic tests.** No sleeps, no real network, no real model.

## Layout

| Path                      | Role                                                                                |
| ------------------------- | ----------------------------------------------------------------------------------- |
| `packages/*/src/index.ts` | Pi wiring only: register tools/commands/hooks, read config                          |
| `packages/*/src/domain/`  | Pure logic, no Pi import, no I/O. Most tests target this                            |
| `packages/*/test/`        | `*.test.ts` (unit/property) and `*.contract.test.ts` (real Pi runtime)              |
| `libs/config`             | per-plugin `epicy/<plugin>.json` loading, merge, validation (private, bundled)      |
| `libs/contracts`          | Cross-plugin `pi.events` types (private, bundled)                                   |
| `libs/testing`            | Real Pi session with a scripted faux model for contract tests (private, tests only) |
| `tooling/check-pack`      | Verifies packed tarballs                                                            |

## Hard rules

- No runtime import between published packages. Cooperation only through `pi.events` types in `libs/contracts`.
- Host packages (`@earendil-works/pi-*`, `typebox`) are `peerDependencies: "*"` and never bundled.
  Internal `libs/*` are `devDependencies: "workspace:*"` and always bundled by tsdown.
- No process-global singletons in libs (each package gets its own copy at runtime).
- Do not start timers/processes in the extension factory; do it in `session_start` or later and clean up in `session_shutdown`.
- Never log prompt text, file contents, commands, paths, URLs or secrets in telemetry.

## Testing

| Kind                   | Tool                                                     | Use for                                                                                                   |
| ---------------------- | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Unit                   | vitest                                                   | Every domain function, with expected values written by hand (never computed by the code under test)       |
| Property / model-based | fast-check (seed fixed globally)                         | Parsers, state machines, merge rules, anything with invariants. Shrunk failures become fixed `it()` cases |
| Contract               | `libs/testing` (real Pi + faux model)                    | The extension's observable behavior inside Pi: tool results, blocked calls, appended entries              |
| Time                   | `vi.useFakeTimers()` / injected clocks                   | Never `setTimeout` waits in tests; use `vi.waitFor` on an observable condition                            |
| Dist                   | `tests/dist.test.ts` (`pnpm check:dist`)                 | The built bundle of every package loads in a real Pi                                                      |
| Mutation               | StrykerJS on `src/domain` (`pnpm mutation`)              | A surviving mutant is a missing assertion; equivalent mutants are left alone                              |
| Coverage               | `@vitest/coverage-v8` floors per layer (`pnpm coverage`) | Only stops regressions; never lower a floor to make a change pass                                         |

- A regression test must fail before the fix and pass after it.
- `.only` is rejected and zero tests fail the run. Every package needs unit and contract tests (`libs/testing/test/structure.test.ts`).
- `fc.assert` returns a Promise in fast-check v5: always `await` it (type-aware lint enforces no floating promises).
- Windows: if the default Git Bash is broken, point `EPICY_TEST_SHELL_PATH` at a working `bash.exe`.

## Commands

```sh
pnpm install
pnpm check            # fmt:check + lint + typecheck + test (run before every commit)
pnpm exec vitest run --project meter
pnpm -r run build && pnpm check:pack && pnpm check:dist
pnpm coverage         # per-layer floors in vitest.config.ts
pnpm mutation         # Stryker on src/domain, break threshold in stryker.config.json; incremental (the first
                      # run takes ~2 min, later runs only redo mutants whose code or tests changed)
pnpm change           # record a change intent for released packages
```

Never run `npm publish` by hand. Bump with `pnpm change` + `pnpm version -r` and push to main: the
Release workflow publishes unpublished versions via npm trusted publishing (plan chapter 15).
