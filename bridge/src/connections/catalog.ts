// The platforms a connection can name, with their drivers and config fields. A driver unit adds
// its platform here and its driver file under `drivers/` (Python files also go in `runner.ts`'s
// `PYTHON_SOURCES`); nothing else changes.

import type { Catalog, Connection, ConnectionSummary, PlatformSpec } from "./types";

export const CATALOG: Catalog = {};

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
