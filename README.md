<p align="center"><img src="docs/assets/epicy.svg" width="160" alt="epicy"></p>

<h1 align="center">epicy</h1>

<p align="center">Small, independent extensions for the <a href="https://pi.dev">Pi coding agent</a>.<br>
Install only the ones you need — like gears in an epicyclic train, each turns on its own.</p>

| Package                                      | What it does                                                 |
| -------------------------------------------- | ------------------------------------------------------------ |
| [@epicy/pi-meter](packages/pi-meter)         | Shows the model its context use, turn and elapsed time       |
| [@epicy/pi-telemetry](packages/pi-telemetry) | Local, anonymous usage records (tool time, outcomes, tokens) |
| [@epicy/pi-guard](packages/pi-guard)         | Allows, asks or denies tool calls, nested calls included     |

```sh
pi install npm:@epicy/pi-meter
```

Each package works alone. When several are installed they cooperate through versioned
`pi.events` messages, never through direct imports. Settings live in `~/.pi/agent/harness.json`
(see [the example](docs/plan/harness.example.json)).

## Development

Node.js 26 and pnpm 12 (`mise install` picks both up from `mise.toml`).

```sh
pnpm install
pnpm check                              # format, lint, typecheck, tests
pnpm exec vitest run --project pi-meter # one package
pnpm -r run build && pnpm check:pack    # build and verify the npm tarballs
pnpm check:dist                         # the built dist loads in a real Pi
pnpm coverage && pnpm mutation          # coverage floors, mutation score (src/domain)
```

Contract tests run a real Pi session against a scripted model (`libs/testing`), so they are
deterministic and need no API key. Rules for contributors and agents: [AGENTS.md](AGENTS.md).
Design plan (Japanese): [docs/plan](docs/plan/README.md).

## License

MIT
