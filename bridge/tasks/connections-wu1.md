# connections-wu1: core plumbing
Read `tasks/_connections-common.md`. Plan §6 WU1, §2, §3, §5.
Own: `bridge/src/connections/{types,catalog,store,policy,runner,routes,extension}.ts` (+ tests), wiring in `bridge/src/server.ts`, `bridge/src/pi/rune-env.ts`, `bridge/src/cli.ts`.
- `runner.ts` dispatches to Python (`uv run --quiet --with <deps> <driver>.py`, JSON envelope `{op,config,args}` -> `{ok,data,error}`), TS REST drivers and MCP; define the driver interface so WU2–WU5 only add a driver file + a catalog entry. Leave Python/TS drivers themselves to later units (a stub registry is fine).
- Policy gate is an explicit state machine (`step(state, event) -> effects`); `confirm-writes` uses `ctx.ui.confirm` in the extension; audit log to `<stateDirectory>/connections-audit.jsonl`, redacted.
- CLI: `pi-rune connections list|test|inspect|pull|push`.
