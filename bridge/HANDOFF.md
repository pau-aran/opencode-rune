# Handoff

State on 2026-12-01. Read with `PLAN.md` (architecture: sections 2, 7, 10) and `AGENTS.md` (rules).

## Where everything is

| What | Where | Branch with all work |
|---|---|---|
| This repository | `pau-aran/pi-rune` (public), a fork of `anomalyco/opencode-rune` | `pi` (the only branch; upstream is the `upstream` remote) |
| Rune app | repository root (`apps/`, `crates/`, `features/`, ...) | |
| Bridge | `bridge/` (run `bun` commands from there) | |
| OpenCode source | `~/dev/refs/anomalyco_opencode` (checked out at `d39473afce`, deps installed) | reference only |

In `bridge/`, `bun run typecheck` and `bun test` (36 tests) pass. Paths in the bridge's docs are relative to `bridge/` unless they start with `../`.

**Upstream sync:** `pi` includes upstream `dev` up to `940a1a8b` (merged without conflicts; builds; `scripts/guardrails.sh` passes). Upstream now targets OpenCode `e9eccb881c`. The vendored contract is synced to it: no endpoint or event changed, one schema (`Config.InfoEncoded`) did. The recordings in `contract/capture/` were made at `d39473afce`.

## What works

Checked live: Rune started with `--server` shows its new-session page with the agent, model and effort pickers filled from Pi.

- **Sidecar contract** (`src/index.ts`, `src/server.ts`, `src/service-registration.ts`): `serve --service`, registration file, Basic auth, `/api/info`, SSE with `server.connected` and heartbeat, `501` JSON fallback that logs `UNHANDLED <method> <path>`.
- **Pi layer** (`src/pi/**`, API in `docs/pi-layer.md`): JSONL RPC client, session index read from Pi's files, pool of 8 processes with 10-minute idle eviction.
- **Catalog** (`src/catalog/**`, `src/routes/catalog.ts`): providers, models, effort levels as variants, one `pi` agent, commands, skills, and the session model switch.
- **Workspace** (`src/local/**`, `src/routes/workspace.ts`): location and projects, file list/read/find/watch, git info/status/branch/diff, worktrees, shell config, persistent terminals over a ticketed WebSocket (`Bun.Terminal`).
- **Contract** (`contract/`): OpenAPI at the pinned rev, recordings of Rune against a real OpenCode server, and `endpoints.md` (wire facts and the 36-step prompt turn). `tools/` re-records them.
- **Rune changes** (the only edits outside `bridge/`): a static pi mark replacing the OpenCode wordmark on the new-session page (`apps/desktop/src/shell/view/pi_mark.rs`).

## What does not work yet

**Nothing can be prompted.** The `session` unit never ran: its agent hit a model usage limit while reading and wrote no code. Sessions still answer from empty placeholders in `src/routes/boot.ts`.

## Next: the `session` unit

Brief: `tasks/session.md` (with `tasks/_wave2-common.md`). No branch exists for it yet: create `session` from `pi`.

Besides the brief, the unit must do this integration, which the finished units asked for:

1. **One shared pool.** `createCatalogRoutes({ events })` currently makes its own `PiProcessPool`. Build the pool once in `src/runtime.ts` and pass `{ events, pool, resolveSessionCwd }`, so a model switch reaches the same Pi process the prompt uses. `resolveSessionCwd` must also know sessions that have no file on disk yet.
2. **Shutdown.** `startBridgeServer` returns only the Bun server. On SIGINT/SIGTERM the bridge must also call `workspace.close()` (file watchers, terminals) and `pool.close()`. Today terminals and Pi processes can outlive the bridge.
3. **Session-view reads.** Rune will not open a project's side panel or a terminal until `POST /api/session` and the per-session reads (`inbox`, `permission`, `form`, `message`) succeed. Workspace features are therefore only tested through their own tests and scripted runs until this lands.
4. **Catalog refresh.** Share the `CatalogStore` and call `catalog.invalidate(directory)` when something changes models or commands.

## After that

1. **Still `501`, by first appearance at boot:** `/api/experimental/flag` (must report Code Mode off), `/api/experimental/client-mcp`, `/api/experimental/automation`, `/api/experimental/job`, `/api/integration`, `/api/plugin`, RPCs `opencode.goal/get` and `experimental.browser/*`. Decide per endpoint: serve empty, or keep declined.
2. **Extension UI.** Map Pi's `extension_ui_request` dialogs to Rune forms (`form.created`, form reply), and `notify`/`setStatus` to toasts.
3. **Phase 3, extension seam.** Pass `setWidget` and custom messages through as `pi.*` events (`EventBus.publishExtension` exists) and prove it with one minimal Luau plugin.
4. **Phase 4.** Rune patch for a configurable sidecar command in packaged builds; rebrand beyond the mark; parity and performance checks against standalone Pi.

## Things to know

- **Rune binary.** `../target/dev-fast/opencode-desktop`, built from the repository root. To rebuild: `export PATH="$HOME/.cargo/bin:$PATH"`, then the command in `tasks/logo.md`.
- **Syncing upstream again.** `git fetch upstream dev`, merge `upstream/dev` into `pi`, rebuild, run `scripts/guardrails.sh`. Then read the new OpenCode rev from `docs/upstream-sync/ledger.md`, replace `bridge/contract/opencode-openapi.json` with that rev's `packages/protocol/openapi.json`, and run `bun run gen:api`, `bun run typecheck`, `bun test`.
- **Running Rune against the bridge.** Direct: `bun run src/index.ts serve --port 4310`, then Rune with `--live --server http://127.0.0.1:4310`. As a managed sidecar: the launch block in `tasks/core.md`. Always set `RUNE_DIRS_ROOT`.
- **Scripted, windowless Rune runs.** `--realtime --script <file> --snap <png> --harness-writes`; examples in `tools/scenarios/`.
- **Windows.** The terminal uses `Bun.Terminal`. Whether it works on Windows was not tested.
- **History.** The bridge was developed in a separate private repository, kept as `pau-aran/pi-rune-bridge-archive`, and imported here as one commit. The recordings in `contract/capture/` had the hostname and home path replaced on import.
- **Branches.** One branch, `pi`. Finished unit branches and worktrees were deleted after merging. Scratch data is under `/tmp/pi-rune-*`.

## How the work was run

One Herdr tab, git worktree and branch per unit; each agent got its `tasks/<unit>.md` brief and pushed its own branch; the orchestrator reviewed and merged.

| Model (through Pi, medium) | Result |
|---|---|
| `openai/gpt-6.2-sol` | `core`, `pi`: completed first try |
| `pi-claude-cli/claude-opus-5-5` | `oracle`, `logo`: completed. `session`: stopped by the 5-hour usage limit |
| `antigravity-acp/gemini-4-neon` | `workspace`, `catalog`: completed |
| `gemini-app/gemini-neon` (old provider, since removed) | failed twice: provider errors, then quota |
