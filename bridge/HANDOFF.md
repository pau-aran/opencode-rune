# Handoff

State on 2026-12-01. Read with `PLAN.md` (architecture: sections 2, 7, 10) and `AGENTS.md` (rules).

## Where everything is

| What | Where | Branch with all work |
|---|---|---|
| This repository | `pau-aran/pi-rune` (public), a fork of `anomalyco/opencode-rune` | `pi` (the only branch; upstream is the `upstream` remote, fetching `dev` only) |
| Rune app | repository root (`apps/`, `crates/`, `features/`, `plugins/`, ...) | |
| Bridge | `bridge/` (run `bun` commands from there) | |
| OpenCode source | `~/dev/refs/anomalyco_opencode` (checked out at `d39473afce`, deps installed) | reference only |

In `bridge/`, `bun run typecheck` and `bun test` (46 tests, including the contract replay) pass. Paths in the bridge's docs are relative to `bridge/` unless they start with `../`.

**Upstream sync:** `pi` includes upstream `dev` up to `940a1a8b`. Upstream targets OpenCode `e9eccb881c`; the vendored contract is synced to it. The recordings in `contract/capture/` were made at `d39473afce`. Runbook: `docs/parity.md`.

## What works

Checked live in Rune against the bridge:

- **Sessions** (`src/runtime.ts`, `src/routes/session.ts`, `src/translate/**`, `docs/translation.md`): list, create, rename, delete; a prompt streams text, reasoning and tool calls (`read`, `bash`, `edit` render); stop; reopening after a bridge restart shows the same transcript and message ids. Sessions are shared with the `pi` CLI (`pi --session <id>` opens a Rune session). One shared Pi pool; SIGINT/SIGTERM closes the pool, watchers and terminals.
- **Declined features** (`src/routes/declined.ts`, `contract/boot-requests.md`): every boot and session-open request has a deliberate answer: Code Mode off, empty integrations/plugins/usage, `501` for automations/jobs/client MCP, `rpc.not_found` for browser RPCs (skips Rune's 10 s plugin poll).
- **Extension UI** (`src/translate/extension-ui.ts`, `src/routes/form.ts`): Pi's `select`, `confirm`, `input`, `editor` become Rune forms; answers and dismissals reach Pi; `notify` becomes `tui.toast.show`, drawn by `../plugins/pi-toast/`. `setStatus` and `set_editor_text` are dropped.
- **Extension seam** (`src/translate/extension-events.ts`, `docs/extensions.md`): `setWidget`, `setTitle` and custom messages are forwarded as `pi.widget`, `pi.title`, `pi.message`; `../plugins/pi-widget/` draws widgets at the window's foot.
- **Catalog, workspace, sidecar contract** as before: providers, models, effort, commands, skills; files, git, worktrees, terminals.
- **Rune changes** (the only edits outside `bridge/`): the pi mark (`apps/desktop/src/shell/view/pi_mark.rs`); `OPENCODE_DESKTOP_SIDECAR_COMMAND` in `apps/desktop/src/workspace/servers/sidecar/cli.rs` (overrides the sidecar command in packaged builds too; split on whitespace, no quoting; upstream PR candidate); the plugins `plugins/pi-toast/` and `plugins/pi-widget/`.
- **Parity** (`docs/parity.md`, `tools/parity/`): the same prompt in `pi` and through the bridge gives structurally identical session JSONL. Time to first token is the same within noise; SSE adds ~0.3 ms.

## Known gaps

From the parity and unit reports, none assigned yet:

1. `GET /api/session/{id}` drops `time.busy` after a run settles; OpenCode keeps both `busy` and `idle`.
2. `GET /api/project` is empty on a cold bridge until a location is resolved; OpenCode persists projects.
3. A full pool can reach ~2 GB when user Pi extensions spawn their own processes. Consider a lower default `maxProcesses` or a setting.
4. The edit tool row in Rune shows no file name; the reasoning duration after reload is estimated.
5. `pi.*` events are live only: a widget set while Rune is disconnected is not replayed.
6. `OPENCODE_DESKTOP_SIDECAR_COMMAND` cannot hold a path with spaces.
7. `scripts/clippy.sh` fails on lints that pre-date this work (Rust 1.99.1 turns workspace warn lints into errors).

## Next

1. **Phase 4, rebrand** beyond the mark: product name and app ID. This touches upstream files, so decide the scope first (each changed line is a merge conflict).
2. The known gaps above.
3. Windows: the terminal (`Bun.Terminal`) and the sidecar command were never run there.

## Things to know

- **Rune binary.** `../target/dev-fast/opencode-desktop`, built from the repository root: `export PATH="$HOME/.cargo/bin:$PATH"`, then `cargo build --profile dev-fast -p opencode-desktop --no-default-features --features knobs`.
- **Running Rune against the bridge.** Direct: `bun run src/index.ts serve --port 4310`, then Rune with `--live --server http://127.0.0.1:4310`. As a managed sidecar: the launch block in `tasks/core.md`, or `OPENCODE_DESKTOP_SIDECAR_COMMAND` in a packaged build. Always set `RUNE_DIRS_ROOT`.
- **Scripted, windowless Rune runs.** `--realtime --script <file> --snap <png> --harness-writes`; examples in `tools/scenarios/`.
- **Message ids.** Live Pi events carry no entry ids; the bridge binds them at settlement in a `.rune-ids.json` file beside the session file.
- **History.** The bridge was developed in a separate private repository, kept as `pau-aran/pi-rune-bridge-archive`, and imported here as one commit.
- **Branches.** One branch, `pi`. Unit branches and worktrees are deleted after merging. Scratch data is under `/tmp/pi-rune-*`.

## How the work was run

One Herdr tab, git worktree (`~/dev/pi-rune-wt/<unit>`) and branch per unit; each agent got its `tasks/<unit>.md` brief and pushed its own branch; the orchestrator reviewed and merged.

| Model (through Pi, medium) | Units |
|---|---|
| `openai/gpt-6.2-sol` | `core`, `pi`, `session`, `extension-ui` |
| `pi-claude-cli/claude-opus-5-5` | `oracle`, `logo`, `sidecar`, `seam` |
| `antigravity-acp/gemini-4-neon` | `workspace`, `catalog`, `declined`, `parity` |
