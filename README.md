# Pi Rune

Pi Rune is the [Rune](https://github.com/anomalyco/rune) desktop app from [OpenCode (Rune)](https://github.com/anomalyco/opencode-rune), driving an unmodified [Pi](https://github.com/earendil-works/pi) coding agent.

```
Pi Rune desktop  ──HTTP + SSE (OpenCode /api)──▶  bridge  ──JSON lines──▶  pi --mode rpc
(apps/, crates/,                                   (bridge/,                (the pi on PATH,
 features/, plugins/)                              Bun + TypeScript)        unchanged)
```

- **Desktop app** (`apps/`, `crates/`, `features/`, `plugins/`): OpenCode (Rune), a native Rust app on Rune, merged regularly from upstream. Pi Rune changes only its name, app ID, mark and a few plugins (see [Differences from upstream](#differences-from-upstream)).
- **Bridge** (`bridge/`): serves the OpenCode server API that the desktop app expects and runs Pi behind it. Sessions are Pi's own, so `pi --session <id>` opens a session started in the app. See [`bridge/PLAN.md`](bridge/PLAN.md) and [`bridge/HANDOFF.md`](bridge/HANDOFF.md).
- **Pi**: the `pi` on your `PATH` (override with `PI_RUNE_PI_BIN`), unmodified. Its models, settings, extensions and skills apply as they do in the terminal.

Pi Rune has no release builds and no updater: build it from source.

## Requirements

- Rust (the toolchain in `rust-toolchain.toml` installs itself through `rustup`).
- [Bun](https://bun.sh) for the bridge.
- Pi: `npm install -g @earendil-works/pi-coding-agent`, signed in to at least one model provider.

## Build

```sh
cargo build --profile dev-fast -p opencode-desktop --no-default-features --features knobs
(cd bridge && bun install)
```

The app is `target/dev-fast/opencode-desktop`. `--profile release` builds an optimised app, which takes much longer ([docs/fast-builds.md](docs/fast-builds.md)).

### Browser

The embedded browser pane (`Ctrl+Alt+B`) installs its CEF sidecar (`apps/browser-engine`) from an index baked into the app at build time (`crates/browser-pane/src/source.rs`). On Linux the default trust is empty, and upstream's feed only serves its latest build, so build a local feed from this repo:

```sh
# Linux (needs curl, jq, tar, strip, zstd)
scripts/browser-engine-feed.sh
```

This writes the archive and `index.json` into `${XDG_DATA_HOME:-~/.local/share}/pi-rune/browser-engine-feed` and prints the two environment variables (`OPENCODE_BROWSER_ENGINE_SOURCE` and `OPENCODE_BROWSER_ENGINE_TRUST=local`) to export before running `cargo build` (including `--profile release-quick` or `--profile release`). `scripts/install-local.sh` picks up that feed automatically when present.

On Windows, run `pwsh scripts/browser-engine-feed.ps1` (writes to `%LOCALAPPDATA%\pi-rune\browser-engine-feed`) and build with the printed `$env:OPENCODE_BROWSER_ENGINE_SOURCE` and `$env:OPENCODE_BROWSER_ENGINE_TRUST`.

Re-run the feed script after an upstream `ENGINE_REVISION` or CEF bump; the app verifies the archive's size and SHA-256 and installs the newer version beside the previous one.

## Run

**Bridge as the app's server** (the app starts and stops it): point the app's sidecar at the bridge. The command is split on whitespace, so the path can't contain spaces.

```sh
OPENCODE_DESKTOP_SIDECAR_COMMAND="bun run $PWD/bridge/src/index.ts" target/dev-fast/opencode-desktop --live
```

**Bridge on its own**, for working on it:

```sh
(cd bridge && bun run src/index.ts serve --port 4310)
target/dev-fast/opencode-desktop --live --server http://127.0.0.1:4310
```

Pi Rune keeps its settings in its own folder (`pi-rune`: `~/.local/share/pi-rune` on Linux, `~/Library/Application Support/pi-rune` on macOS, `%APPDATA%\pi-rune` on Windows; `pi-rune.debug` for a debug or `dev-fast` build), apart from OpenCode (Rune)'s. `RUNE_DIRS_ROOT=<folder>` moves every folder the app writes under `<folder>`, for a throwaway run.

## Checks

```sh
scripts/guardrails.sh                        # the app: architecture, file size and table checks
(cd bridge && bun run typecheck && bun test) # the bridge
```

The app has no automated tests by upstream policy ([AGENTS.md](AGENTS.md)); check a change by running it. The bridge's tests include a replay of recorded OpenCode traffic ([`bridge/docs/parity.md`](bridge/docs/parity.md)).

## Differences from upstream

Outside `bridge/`, Pi Rune changes as few lines as it can, because every changed line is a merge conflict with upstream:

- Name **Pi Rune** and app ID **`dev.pauaran.pi-rune`** (data folder `pi-rune`, URL scheme `pi-rune`).
- No self-update: upstream's release feed ships OpenCode (Rune), which must not replace Pi Rune.
- The pi mark, `OPENCODE_DESKTOP_SIDECAR_COMMAND`, and the `plugins/pi-toast` and `plugins/pi-widget` plugins for Pi's extension UI.

[ARCHITECTURE.md](ARCHITECTURE.md) describes the app's crates and how they fit together.

## Credits and licenses

Pi Rune builds on:

| Project | By | License |
| --- | --- | --- |
| [OpenCode (Rune)](https://github.com/anomalyco/opencode-rune): the desktop app this repository is forked from | Anomaly | MIT ([LICENSE](LICENSE)) |
| [Rune](https://github.com/anomalyco/rune): the UI engine | Anomaly | MIT |
| [OpenCode](https://github.com/anomalyco/opencode): the server API the bridge speaks, and the reference for the app's behaviour | Anomaly (opencode) | MIT |
| [Pi](https://github.com/earendil-works/pi): the coding agent (`@earendil-works/pi-coding-agent`) | Earendil Works | MIT |

The app's bundled third-party code is listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Pi Rune is not affiliated with or endorsed by Anomaly, OpenCode or Earendil Works.
