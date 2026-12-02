# subsessions: Pi Rune works like Herdr: agents spawn and drive sessions in tabs

Bridge (TypeScript), a Pi skill, one small `plugins/pi-*` plugin. Read `tasks/_wave7-common.md` first.

## Goal
A Pi agent running in a Pi Rune session can, like Herdr's agents: spawn a child session (optionally in another project folder or worktree) with a prompt, see it open as a tab, wait for it to settle (idle / working / blocked on a form / done), read its last reply, send it more prompts, stop it, and list sessions with their status and place. The user sees children under their parent in the sidebar (unit `sidebar-tree` draws that; you supply the data).

## Today
`src/routes/session.ts` rejects `parentID` ("Pi does not create child sessions"). `src/runtime.ts` `savedSession(summary, parentID?)` already carries a parent. Pi Rune's sidebar already orders subagents after their parent (`apps/desktop/src/shell/view/sidebar/grouping.rs`), keyed on `Session.Info.parentID`. The API has no endpoint to open a tab; the bridge already forwards custom events to Luau plugins (`pi.widget` -> `plugins/pi-widget/`).

## Build
1. **Child sessions**: accept `parentID` on create, persist it (survives a bridge restart; pick a store next to the existing `.rune-ids.json` / `projects.sqlite`), list/filter by it, and emit the usual events so Pi Rune shows the child. Expose live status per session (idle / working / blocked / done-unseen if you can) on the session info or a bridge-only route.
2. **Control CLI**: `pi-rune` commands, served from the bridge (a subcommand of `src/index.ts`, so the compiled `pi-rune-bridge` has it too; `bridge/scripts/compile.ts` already builds that). Model them on `herdr agent`: `session list|get|new|prompt [--wait --timeout]|wait [--until]|read [--lines]|stop|open`. JSON output. They find the bridge via the service file it already writes and the caller's session via env vars the bridge injects into every Pi process it spawns (e.g. `PI_RUNE_SESSION_ID`, `PI_RUNE_URL`; check `src/pi/` for where Pi is spawned).
3. **Open as a tab**: `session open` (and `new` by default) publishes a bridge event that a new `plugins/pi-sessions/` plugin turns into "open this session in a tab" through the plugin API (`crates/opencode-plugin-spec/docs/api.md`; find the call that opens a session tab, without focus by default like Herdr's `--no-focus`). `--strict` Luau, `plugins/pi-rune-skip.txt` untouched.
4. **Skill**: `skills/pi-rune/SKILL.md` in this repo, in the style of `herdr --skill` (check it, read `/home/lrdsnow/.agents/skills/herdr/SKILL.md` and the `writing-for-agents` skill at `/home/lrdsnow/.agents/skills/writing-for-agents/SKILL.md`). The bridge makes Pi load it for Pi Rune sessions only (Pi's `--skill` flag or equivalent, see `pi --help`), so the CLI is only advertised where it works.

## You own
`bridge/src/**` except `src/catalog/**` and `src/routes/integration.ts` (units `pi-packages`, `pi-config`), `bridge/docs/`, `skills/pi-rune/`, `plugins/pi-sessions/`.

## Ports
Bridge `4341` for direct runs.

## Done when
A screenshot you looked at shows a parent session whose Pi spawned two children through the skill (one in another folder), both opened as tabs and listed under the parent; `pi-rune session wait/read` returned the child's reply. Tests cover parentID persistence and the CLI's JSON. Commit each step and push.
