# Connections

The platform connection registry the plan (`connections-plan.md`) describes. Code: `src/connections/`.

## Config

`<state>/pi-rune/connections.json` (or the file `PI_RUNE_CONNECTIONS` names), with `<workspace>/.pi-rune/connections.json` merged on top by `id` (`config` merges key by key):

```json
{ "connections": [
  { "id": "warehouse-dev", "platform": "postgres", "stage": "warehouse", "env": "dev", "policy": "confirm-writes",
    "config": { "host": "localhost", "password": "${PGPASSWORD}" } }
] }
```

`env` defaults to `dev`, `policy` to `confirm-writes`. `${NAME}` is filled from the environment only when a driver runs; a missing variable fails the call.

## Flow

- **Agent:** `extension.ts` (passed to every Pi with `--extension`) registers `connections_list`, `platform_inspect`, `platform_pull` and `platform_push`, active only while the workspace has connections. They call `POST /pi-rune/connections/{list,run,push,confirm}` with the session's token (`routes.ts`), as the browser tools do.
- **CLI:** `pi-rune connections list|test|inspect|pull|push` runs in its own process, with no bridge. A `confirm-writes` push needs `--yes`, which is refused inside a Pi session (`PI_RUNE_SESSION_ID` set): there the person approves through `platform_push`.
- **Push gate:** `policy.ts`, an explicit state machine (`stepGate`). `read-only` denies, `full` runs, `confirm-writes` runs the driver's dry run when it has one and asks the person: through the bridge, the push answers `{ type: "confirm", id, title, message }`, the extension calls `ctx.ui.confirm`, and `confirm { id, approved }` resumes the same request. Executed pushes append a redacted line to `<state>/pi-rune/connections-audit.jsonl`.

## Adding a driver

1. Write the driver:
   - Python: `src/connections/drivers/python/<platform>.py` reads `{ op, config, args }` from stdin and prints `{ ok, data }` or `{ ok: false, error }` as its **last** stdout line. Add every `.py` file it needs to `PYTHON_SOURCES` in `runner.ts` (a compiled bridge writes them to `<state>/pi-rune/connections/python/`).
   - TypeScript: `src/connections/drivers/<platform>.ts` default-exports a `Driver` (`types.ts`).
2. Add the platform's entry to `CATALOG` in `catalog.ts`: `driver` (`{ kind: "python", script, deps }` or `{ kind: "ts", load: () => import(...).then((m) => m.default) }`), its config `fields` and whether `push` supports `dry_run`.

Operations and their `args`:

| op | args |
|---|---|
| `test` | `{}` |
| `inspect` | `{ target?, limit? }` |
| `pull` | `{ query?, resource?, limit?, output_file? }` |
| `push` | `{ action, payload, dry_run }`; `dry_run: true` must write nothing |

Drivers run with the workspace as their working directory and the bridge's (or CLI's) environment, so the person's SSO, profiles and `~/.databrickscfg` apply.
