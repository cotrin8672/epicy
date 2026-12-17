<p align="center"><img src="https://raw.githubusercontent.com/cotrin8672/epicy/main/docs/assets/epicy.svg" width="120" alt="epicy"></p>

# @epicy/pi-meter

Lets the model see how much room it has left. After every turn that continues with tool results,
one hidden line is added for the next model request:

```text
[ctx ~54k/128k | turn 23 | elapsed 8m12s | jobs 2]
```

- `turn` and `elapsed` count from the start of the current request.
- Unknown values are left out, never guessed. `jobs` appears only when `@epicy/pi-shell` reports it.
- It never starts an extra model request.

```sh
pi install npm:@epicy/pi-meter
```

## Commands

`/hmeter model` (default), `/hmeter tui` (status bar only), `/hmeter off` — for the current session.

## Configuration

`~/.pi/agent/harness.json` (or `.pi/harness.json` in a trusted project):

```json
{ "plugins": { "meter": { "enabled": true, "delivery": "model", "showJobs": true } } }
```

MIT
