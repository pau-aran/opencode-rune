# connections-wu3: cloud warehouses
Read `tasks/_connections-common.md`. Plan §1, §6 WU3. Builds on WU2's `base.py`/`sql_base.py` (on `feat/connections`).
Own: `bridge/src/connections/drivers/python/{snowflake,bigquery,databricks}.py` + catalog entries. Adapt from DataHub `snowflake/`, `bigquery_v2/`, `unity/`. Auth: Snowflake `externalbrowser` default, BigQuery `gcloud` ADC (+ `dry_run` bytes estimate), Databricks `~/.databrickscfg`/OAuth U2M + SQL warehouse + job trigger/status. No live creds: verify import, config validation and error paths.
