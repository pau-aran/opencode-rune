# Wave 7: shared rules

`tasks/_wave6-common.md` applies (machine, worktree `~/dev/pi-rune-wt/<unit>`, branch `<unit>`, shared `CARGO_TARGET_DIR=$HOME/dev/pi-rune/target`, isolated `PI_CODING_AGENT_DIR` for anything that writes Pi config, push after every work unit, never push `pi`). Additions:

- `pi` now includes upstream `dev` up to `301cf1be` (merged at the start of this wave). Five units run in parallel; stay inside the files your brief owns and put what you need from others in your report.
- The user's own Pi Rune runs from `~/dev/pi-rune-bin/` with the real profile. Never touch that folder or its processes, and never use the real profile: always `RUNE_DIRS_ROOT=/tmp/pi-rune-<unit>` and `XDG_STATE_HOME=/tmp/pi-rune-<unit>/state`.
- Herdr is the model for items 1 and 4: run `herdr --skill` and read it for the vocabulary (workspace/tab/pane, agent states idle/working/blocked/done, `--wait`, read output).
- Behaviour Pi Rune adds on purpose (no official equivalent) goes in fork-owned files (`plugins/pi-*`, `bridge/`, new files) where possible; cite "Pi Rune:" in a comment at any upstream site you touch, and count upstream lines in your report.
- Before your final push: `scripts/guardrails.sh` (all units; it includes the folder-shape rule) and, for bridge changes, `bun run typecheck && bun test`.
