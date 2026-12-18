<p align="center"><img src="docs/assets/epicy.svg" width="160" alt="epicy"></p>

<h1 align="center">epicy</h1>

<p align="center">Small, independent extensions for the <a href="https://pi.dev">Pi coding agent</a>.<br>
Install only the ones you need — like gears in an epicyclic train, each turns on its own.</p>

| Package                                        | npm                                                                                                             | What it does                                                                  |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| [@epicy/meter](packages/meter)                 | [![npm](https://img.shields.io/npm/v/@epicy/meter)](https://www.npmjs.com/package/@epicy/meter)                 | Context %, elapsed, turns, running agents and jobs                            |
| [@epicy/shell](packages/shell)                 | [![npm](https://img.shields.io/npm/v/@epicy/shell)](https://www.npmjs.com/package/@epicy/shell)                 | One `bash` tool; long builds continue as background jobs                      |
| [@epicy/guard](packages/guard)                 | [![npm](https://img.shields.io/npm/v/@epicy/guard)](https://www.npmjs.com/package/@epicy/guard)                 | Capability, path and web rules for direct and nested tools                    |
| [@epicy/search](packages/search)               | [![npm](https://img.shields.io/npm/v/@epicy/search)](https://www.npmjs.com/package/@epicy/search)               | A smarter `grep`: matches spread across files                                 |
| [@epicy/adaptive-edit](packages/adaptive-edit) | [![npm](https://img.shields.io/npm/v/@epicy/adaptive-edit)](https://www.npmjs.com/package/@epicy/adaptive-edit) | Edit format per model; no edits on top of unseen changes                      |
| [@epicy/subagents](packages/subagents)         | [![npm](https://img.shields.io/npm/v/@epicy/subagents)](https://www.npmjs.com/package/@epicy/subagents)         | In-process explorer / reviewer / web_searcher subagents                       |
| [@epicy/web](packages/web)                     | [![npm](https://img.shields.io/npm/v/@epicy/web)](https://www.npmjs.com/package/@epicy/web)                     | Exa `web_search`, safe `web_fetch` and `web_find` with refs                   |
| [@epicy/context](packages/context)             | [![npm](https://img.shields.io/npm/v/@epicy/context)](https://www.npmjs.com/package/@epicy/context)             | Predicts compaction and can mask old tool results (opt-in)                    |
| [@epicy/telemetry](packages/telemetry)         | [![npm](https://img.shields.io/npm/v/@epicy/telemetry)](https://www.npmjs.com/package/@epicy/telemetry)         | Local, anonymous metrics for tools, tokens, guard, web, context and subagents |

## Install

```sh
pi install npm:@epicy/meter
pi install npm:@epicy/shell
```

Some combinations that work well:

| You want to…                          | Install                       |
| ------------------------------------- | ----------------------------- |
| see how much context and time is left | `meter`                       |
| run long builds on Windows            | `shell`, `meter`              |
| keep the model inside your workspace  | `guard`                       |
| research papers or external specs     | `web`, `subagents`            |
| compare harness setups                | `telemetry` (+ what you test) |

Each package works alone. When several are installed they cooperate through versioned `pi.events`
messages, never through direct imports — for example `meter` shows the job count that `shell`
reports, and `telemetry` counts the model requests made by `subagents`.

## Configuration

Everything is optional. Each package reads its own file, `~/.pi/agent/epicy/<package>.json`, and —
for trusted projects — `.pi/epicy/<package>.json` (`guard`, `web` and `subagents` read the user file
only, so a project can never widen what you allowed). Keys sit at the top level; per-model
overrides go under `profiles`:

```text
~/.pi/agent/epicy/
  shell.json       { "waitSeconds": 120 }
  guard.json       { "mode": "trusted" }
  adaptive-edit.json
                   { "format": "native", "profiles": { "anthropic/claude-sonnet-5": { "format": "replace" } } }
```

Each package README lists its keys; [docs/plan/config-examples](docs/plan/config-examples) shows them
all. The shared `harness.json` of 0.1 is no longer read: move each `plugins.<name>` section into
`epicy/<name>.json` and each `profiles["<model>"].<name>` into that file's `profiles`.

## Supply chain

Every release is built and published by GitHub Actions through
[npm trusted publishing](https://docs.npmjs.com/trusted-publishers/), with a signed
[provenance statement](https://docs.npmjs.com/generating-provenance-statements/) that links each
tarball to the commit and workflow that built it. Before publishing, CI checks every tarball and
loads the built bundle in a real Pi session. No npm token exists anywhere.

## Development

Node.js 26 and pnpm 12 (`mise install` picks both up from `mise.toml`).

```sh
pnpm install
pnpm check                              # format, lint, typecheck, tests
pnpm exec vitest run --project meter    # one package
pnpm -r run build && pnpm check:pack    # build and verify the npm tarballs
pnpm check:dist                         # the built dist loads in a real Pi
pnpm coverage && pnpm mutation          # coverage floors, mutation score (src/domain)
```

Contract tests run a real Pi session against a scripted model (`libs/testing`), so they are
deterministic and need no API key. Rules for contributors and agents: [AGENTS.md](AGENTS.md).
Design plan (Japanese): [docs/plan](docs/plan/README.md).

### Releasing

```sh
pnpm change @epicy/shell --bump patch --summary "Fix …"   # with the change, in its PR
pnpm version -r                                           # bump versions + CHANGELOGs
git commit -am "release: …" && git push                   # Release workflow publishes
```

The [Release workflow](.github/workflows/release.yml) publishes every package whose version is not
on npm yet, so it can simply be re-run after a failure.

## License

MIT
