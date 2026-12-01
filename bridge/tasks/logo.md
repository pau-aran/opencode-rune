# logo: replace the OpenCode wordmark on the new-session page with a `π` mark

Repo: the Rune fork, worktree `~/dev/opencode-rune-wt/logo`, branch `logo` (based on `pi`). Follow that repo's `AGENTS.md`: no tests, explicit state machines, guardrails.

## Goal
A new-session tab shows a static `π` mark where the OpenCode wordmark was, drawn in the same pin-grid style and placement so it looks native in dark and light themes.

## Constraint: smallest possible diff against upstream
Upstream changes this repo daily and we merge it regularly. Every line changed in an upstream file is a future merge conflict.

- The wordmark is drawn by the Easter-egg feature (`features/egg`), called from `apps/desktop/src/shell/view/draft.rs`. Leave `features/egg` unchanged.
- Add the new mark as new code in a new file, and change only the call site in `draft.rs` to use it. The Easter egg stops appearing on that page; that is accepted.
- The mark is static: no interaction, no animation, no state.

## Build and look
```sh
export PATH="$HOME/.cargo/bin:$PATH"
cargo build --profile dev-fast -p opencode-desktop --no-default-features --features knobs
RUNE_DIRS_ROOT=/tmp/pi-rune-logo ./target/dev-fast/opencode-desktop --fixture apps/desktop/assets/fixture.json
```
`target/` in this worktree is a pre-seeded copy, so the first build recompiles only workspace crates. A fixture run needs no server. The repo's `--snap` mode renders a view to PNG offscreen (see `README.md`); a live window can be captured with `grim` using geometry from `hyprctl clients -j`. Close every window you open.

## Done when
- You looked at a screenshot of a new-session tab in dark theme and one in light theme, and each shows the `π` mark, centred where the wordmark was, with no OpenCode wordmark.
- `scripts/guardrails.sh` passes.
- `git diff --stat pi..logo` touches `draft.rs`, the new file, and only the module/registration lines needed to reach it.
- The branch is committed in one work unit and pushed.

Report: the diff stat, where the two screenshots are saved, and anything in this brief that turned out wrong.
