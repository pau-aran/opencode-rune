# connections-wu6: skill & verification
Read `tasks/_connections-common.md`. Plan §6 WU6. Runs after WU1–WU5 landed.
Own: `skills/pi-rune/SKILL.md`, fixes found during verification. Document the 4 tools and safe usage. Run typecheck + `bun test`, `scripts/guardrails.sh`, and verify `pi-rune connections` CLI and the tools in a live bridge + Pi session against local Postgres (isolated profile). Review the whole `feat/connections` diff vs `main` for consistency and dead code.
