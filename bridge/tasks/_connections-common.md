# Connections: shared rules

Plan: `bridge/docs/connections-plan.md` (read it fully). Read `bridge/AGENTS.md` and `bridge/PLAN.md` §2 and §7 first.

## Git
- Commit and push only as the GitLab user: author/committer `Pau Aran Miguel <paran@hiberus.com>` (set per worktree with `git config --worktree user.name/user.email`; check `git log -1 --format='%an <%ae>'` before pushing). Pushes authenticate as `paran` via the `glab` credential helper already configured.
- Integration branch: `feat/connections` on remote `gitlab` (https://gitlabdes.hiberus.com/paran/pi-rune). Never push to `main`, `origin` or `upstream`.
- Your worktree is `~/dev/stack/pi-rune-wt/<unit>` on branch `feat/connections-<unit>`, cut from `gitlab/feat/connections`.
- Commit each work unit as you go (behaviour + its `bun test` + docs, short imperative subject, no AI trailers) and `git push gitlab feat/connections-<unit>` after each commit.
- When done: `git fetch gitlab && git rebase gitlab/feat/connections`, rerun checks, then `git push gitlab HEAD:feat/connections` (fast-forward). If rejected because another unit landed first, fetch, rebase, recheck, retry. Never force-push `feat/connections`.
- Other units run in parallel: stay inside the files your brief owns; small additive edits to shared files (`types.ts`, `catalog.ts`, `runner.ts`) are fine, expect to rebase.

## Code
- Everything under `bridge/` (plus `skills/pi-rune/SKILL.md` in WU6). No Rust edits.
- Mirror the pattern of `bridge/src/browser/` (routes, per-session agent token, auto-injected extension) and `bridge/src/pi/rune-env.ts` (note: the plan's `pi-rune-env.ts` touchpoint now lives at `bridge/src/pi/rune-env.ts`). Remember the compiled bridge (`bun build --compile`, `isVirtualBunfsPath`): any file run from disk (extension, Python drivers) must be written out to the state directory like `browser/extension.ts` is.
- `bridge/AGENTS.md` rules apply: smallest diff, explicit state machines for anything with phases (policy gate), cross-platform paths/argument arrays.
- DataHub source is at `/home/paran/dev/stack/clone/datahub` (Apache 2.0). Adapt from it as the plan maps, strip MCP/Avro/GMS/telemetry, and put an Apache 2.0 attribution header (original path + "Modified for Pi Rune") in adapted files.
- Never put credentials in files. No live cloud credentials exist: verify with typecheck, `bun test`, and a local Postgres if one is available (docker is fine; `uv` is installed).
- Use `RUNE_DIRS_ROOT=/tmp/pi-rune-<unit>` and `XDG_STATE_HOME=/tmp/pi-rune-<unit>/state` for any bridge run; never touch the user's real profile or processes you did not start.

## Done
`cd bridge && bun install && bun run typecheck && bun test` pass, landed on `feat/connections`, then print a final report (what landed, commits, anything left or needed from other units) ending with the line `<UNIT> DONE`.
