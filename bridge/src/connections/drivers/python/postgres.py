# Adapted from DataHub (https://github.com/datahub-project/datahub), Apache License 2.0,
# (c) 2015 LinkedIn Corp.:
#   metadata-ingestion/src/datahub/ingestion/source/sql/postgres/source.py (BasePostgresConfig)
#   metadata-ingestion/src/datahub/ingestion/source/sql/postgres/query.py (list_databases)
#   datahub-web-react/src/app/ingestV2/source/builder/RecipeForm/postgres.ts (fields)
# Modified for Pi Rune: a connection registry driver on psycopg 3, without DataHub's ingestion,
# lineage, RDS IAM auth or emitters.
"""Postgres: `SqlDriver` with read-only pull transactions and the server's databases in `inspect`.

Config: `host_port`, `database`, `username`, `password` (or libpq's own `PGPASSWORD` / `~/.pgpass`),
or a whole `sqlalchemy_uri`; `options` go to SQLAlchemy's `create_engine`.
"""

from typing import Any, Dict

import sqlalchemy as sa

from protocol import serve
from sql_base import SqlDriver

# Template databases cannot be connected to; rdsadmin is AWS RDS's own.
POSTGRES_SYSTEM_DATABASES = ("template0", "template1", "rdsadmin")


class PostgresDriver(SqlDriver):
    platform = "postgres"
    scheme = "postgresql+psycopg"

    def read_connection(self) -> sa.engine.Connection:
        # Override configured autocommit for reads and previews so the dialect starts a read-only transaction.
        return self.engine.execution_options(isolation_level="READ COMMITTED", postgresql_readonly=True).connect()

    def test(self, args: Dict[str, Any]) -> Any:
        result = super().test(args)
        with self.engine.connect() as conn:
            row = conn.exec_driver_sql("SELECT current_database(), current_user").one()
        return {**result, "database": row[0], "user": row[1]}

    def inspect(self, args: Dict[str, Any]) -> Any:
        result = super().inspect(args)
        if args.get("target"):
            return result
        with self.engine.connect() as conn:
            rows = conn.execute(
                sa.text("SELECT datname FROM pg_database WHERE NOT (datname = ANY(:system)) ORDER BY datname"),
                {"system": list(POSTGRES_SYSTEM_DATABASES)},
            )
            return {"databases": [row[0] for row in rows], **result}


if __name__ == "__main__":
    serve(PostgresDriver)
