# connections-wu2: Python protocol + SQL base + Postgres
Read `tasks/_connections-common.md`. Plan §4, §6 WU2. Builds on WU1 (already on `feat/connections`).
Own: `bridge/src/connections/drivers/python/{protocol,base,sql_base,postgres}.py`, Postgres catalog entry, runner hookup.
- Validate end to end with a local Postgres (docker): `test`/`inspect`/`pull` incl. Parquet/CSV spill to `<workspace>/.pi-rune/data/`, `push` with `EXPLAIN` dry-run and the confirm gate, via `pi-rune connections` CLI.
- Keep `base.py`/`sql_base.py` reusable by Snowflake/BigQuery/Databricks (WU3) and S3/dbt (WU4).
