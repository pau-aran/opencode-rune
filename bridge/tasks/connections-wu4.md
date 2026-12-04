# connections-wu4: storage & transform
Read `tasks/_connections-common.md`. Plan §1, §6 WU4. Builds on WU2's `base.py` (on `feat/connections`).
Own: `bridge/src/connections/drivers/python/{s3,dbt}.py` + catalog entries. Adapt from DataHub `s3/`, `aws/aws_common.py`, `dbt/`. S3: profiles/SSO/role assumption, inspect buckets/prefixes/Parquet schema, pull download/sample, push upload/copy/delete (policy-gated). dbt: local `dbt` CLI, inspect manifest/models, pull compiled SQL/run results, push run/test/build with `--select`. Verify dbt against a local dbt-postgres project if feasible.
