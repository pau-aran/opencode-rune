# connections-wu5: orchestration & extensibility
Read `tasks/_connections-common.md`. Plan §1, §6 WU5. Builds on WU1 (on `feat/connections`).
Own: `bridge/src/connections/drivers/{airflow,mcp}.ts` (+ tests) + catalog entries. Airflow: REST v1/v2 (inspect DAGs/tasks/runs, pull logs/XCom/history, push trigger/pause/clear). MCP: stdio + streamable-HTTP client wrapping any MCP server under the registry/policy layer (check whether `bridge/` or deps already have an MCP client to reuse). Test against a fake HTTP server / a tiny stdio MCP server.
