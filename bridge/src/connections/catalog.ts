// The platforms a connection can name, with their drivers and config fields. A driver unit adds
// its platform here and its driver file under `drivers/` (Python files also go in `runner.ts`'s
// `PYTHON_SOURCES`); nothing else changes.

import type { Catalog, Connection, ConnectionSummary, PlatformSpec } from "./types";

export const CATALOG: Catalog = {
  airflow: {
    label: "Apache Airflow",
    driver: { kind: "ts", load: async () => (await import("./drivers/airflow")).airflowDriver },
    fields: [
      { name: "base_url", required: true },
      { name: "api_version" },
      { name: "username" },
      { name: "password", secret: true },
      { name: "token", secret: true },
      { name: "headers" },
      { name: "timeout_ms" },
    ],
    dryRun: true,
  },
  mcp: {
    label: "MCP Server",
    driver: { kind: "ts", load: async () => (await import("./drivers/mcp")).mcpDriver },
    fields: [
      { name: "transport" },
      { name: "command" },
      { name: "args" },
      { name: "env" },
      { name: "cwd" },
      { name: "url" },
      { name: "token", secret: true },
      { name: "headers" },
      { name: "timeout_ms" },
    ],
    dryRun: false,
  },
};

/** The config problems that stop a connection's driver from running: missing required fields. */
export function validateConfig(spec: PlatformSpec, config: Record<string, unknown>): string[] {
  return spec.fields
    .filter((field) => field.required && (config[field.name] === undefined || config[field.name] === ""))
    .map((field) => `Missing config.${field.name}`);
}

export function summarize(connection: Connection, catalog: Catalog = CATALOG): ConnectionSummary {
  const spec = catalog[connection.platform];
  const capabilities = !spec
    ? []
    : ["test", "inspect", "pull", ...(connection.policy === "read-only" ? [] : ["push"]), ...(spec.dryRun ? ["dry_run"] : [])];
  const { id, platform, stage, env, policy } = connection;
  return { id, platform, ...(stage ? { stage } : {}), env, policy, capabilities };
}
