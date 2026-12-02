# An existing Pi setup in Pi Rune

A person who already uses Pi opens Pi Rune for the first time. This page lists what Pi Rune takes from their Pi setup, what it does not, and why. Pi Rune only reads Pi's files; it never writes `settings.json`, `auth.json`, `models.json` or session files (apart from its own `.rune-ids.json` beside a session).

## Audit (2026-12-01)

Method: a fresh Pi Rune profile (`RUNE_DIRS_ROOT=/tmp/pi-rune-pi-config/rune-<run>`, bridge state under the same root) against a copy of the user's `~/.pi/agent` (`PI_CODING_AGENT_DIR=/tmp/pi-rune-pi-config/pi-agent`: 82 session folders, `enabledModels` with 9 patterns, `defaultProvider`/`defaultModel`/`defaultThinkingLevel`, a custom theme), Pi Rune from `pi` at `6cd11d8c`, windowless `--realtime --script --snap`.

| First-run screen or default | Before | Now |
|---|---|---|
| First window | Desktop's onboarding creates `Documents/Default Project`, adds it and opens a draft there. | The server lists Pi's projects: they become the used projects, most recent first, and the draft opens in the latest one. Without Pi history, the Default Project as before. |
| Home › Projects | Only Default Project. `/api/project` listed Pi folders only after a session list, all with the same activity time (each read bumped it), including deleted folders and the bare repository of `.bare` layouts. | Every existing folder with Pi sessions, ordered by its newest session. |
| Home › sessions | Pi's sessions listed (already worked). | Unchanged. |
| Model in the composer | Pi's default model (`defaultProvider`/`defaultModel`). Already worked through `/api/agent` and `/api/model/default`. | Unchanged. |
| Effort in the composer | Pi's `defaultThinkingLevel`. Already worked. | Unchanged. |
| Model picker | All 76 Pi models listed (the bridge sends no release date, so Pi Rune shows every model by default). | Pi's scoped models (`enabledModels`, as Pi resolves them) and the active model; the rest through search and Settings › Models. |
| Providers / Connect | Pi's providers and credentials (wave 6). | Unchanged. |
| Color scheme | Pi Rune follows the system. | Unchanged (see below). |
| Pi keybindings, `hideThinkingBlock`, `outputPad`, terminal settings | Not used. | Unchanged: TUI settings with no Pi Rune equivalent. |

Screenshots of the runs: `/tmp/pi-rune-pi-config/shots/` (`base-home.png` before, `first-run4.png` first window, `home.png` Home, `picker.png` model picker).

## Projects

`GET /api/project` first registers each folder from Pi's session history (`PiSessionIndex.list()`, the same index the session routes use) that still exists, once per bridge process, with its newest session's time as `time.active`. Folders that no longer exist are left out of the list. A folder's activity moves forward when one of its Pi sessions has newer activity (session listing passes it); a plain location read from Pi Rune does not move it, because Pi Rune reads the location of every project it adds.

Pi Rune's first launch (`apps/desktop/src/workspace/lifecycle/launch/onboarding.rs`) sets those projects as used, in the server's order, and opens a new session in the first. A folder that gets its first Pi session later is listed by the server and shows under Home's other projects; Pi Rune does not add it to the used list on its own.

## Models

Pi Rune's picker shows a model by default when it has no release date (`time.released: 0`) and hides one released more than six months ago (`crates/session-view/src/pickers/mod.rs` `shown_models`, after `packages/app/src/providers/models.tsx`). A Manage models switch (`ModelPrefs.user`) overrides that default for its model.

The bridge's catalog probe asks Pi for its scoped models (`ctx.scopedModels`, the same set as `/scoped-models`, so Pi's own glob and fuzzy matching applies). When Pi has a scope, every model outside it, except the active model, gets `time.released: 1`. Consequences:

- A first start shows Pi's scoped models.
- A later change to `enabledModels` reaches Pi Rune within the catalog cache time (60 s) for every model the user has not switched in Pi Rune.
- A switch set in Pi Rune keeps winning; Pi Rune never writes Pi's scope back.
- Pi Rune does not display release dates, so the placeholder date is not visible.

Alternatives not used: `enabled: false` removes the model from Pi Rune entirely (no search, no Settings switch); writing Pi Rune's prefs from the bridge is not possible (they are client state) and would fight later Pi Rune toggles.

## Not taken from Pi

- **Theme.** Pi's `theme` names a theme (`dark`, `light` or a custom one such as `catppuccin-macchiato`), not a color scheme; a custom theme's darkness is not declared. Pi Rune's color scheme is client state with no server input. Mapping only `dark`/`light` would need a new server-to-client channel and Rust changes; Pi without a `theme` already picks by the terminal background, which matches Pi Rune following the system.
- **Thinking level per scoped model** (`provider/id:high`): Pi Rune remembers effort per model in its own prefs.
- **TUI settings** (keybindings, `hideThinkingBlock`, editor and terminal options): no Pi Rune equivalent.
