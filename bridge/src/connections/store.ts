// Where connections come from: the global `<stateDirectory>/connections.json` (or
// `PI_RUNE_CONNECTIONS`), with the workspace's `<cwd>/.pi-rune/connections.json` merged on top by
// `id`. Both files hold `{ "connections": [ … ] }`. Secrets stay out of them: a config value may
// be a `${ENV_VAR}` reference, expanded only when a driver runs.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PLATFORMS, POLICIES, type Connection, type PlatformId, type Policy } from "./types";

export type LoadedConnections = { connections: Connection[]; errors: string[] };

export function connectionFiles(cwd: string, stateDirectory: string | undefined, env: NodeJS.ProcessEnv): string[] {
  const global = env.PI_RUNE_CONNECTIONS || (stateDirectory ? join(stateDirectory, "connections.json") : undefined);
  return [...(global ? [global] : []), join(cwd, ".pi-rune", "connections.json")];
}

export function loadConnections(cwd: string, stateDirectory: string | undefined, env: NodeJS.ProcessEnv = process.env): LoadedConnections {
  const merged = new Map<string, Record<string, unknown>>();
  const errors: string[] = [];
  for (const file of connectionFiles(cwd, stateDirectory, env)) {
    for (const entry of readEntries(file, errors)) {
      const id = entry.id;
      if (typeof id !== "string" || !id) {
        errors.push(`${file}: a connection has no id`);
        continue;
      }
      const base = merged.get(id);
      merged.set(id, base ? { ...base, ...entry, config: { ...asRecord(base.config), ...asRecord(entry.config) } } : entry);
    }
  }
  const connections: Connection[] = [];
  for (const entry of merged.values()) {
    const connection = toConnection(entry);
    if (typeof connection === "string") errors.push(connection);
    else connections.push(connection);
  }
  return { connections, errors };
}

/** `config` with every `${NAME}` replaced from `env`, or the names that are not set. */
export function expandConfig(config: Record<string, unknown>, env: NodeJS.ProcessEnv): { ok: true; config: Record<string, unknown> } | { ok: false; missing: string[] } {
  const missing = new Set<string>();
  const expand = (value: unknown): unknown => {
    if (typeof value === "string") {
      return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name: string) => {
        const found = env[name];
        if (found === undefined) missing.add(name);
        return found ?? "";
      });
    }
    if (Array.isArray(value)) return value.map(expand);
    if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, expand(inner)]));
    return value;
  };
  const expanded = expand(config) as Record<string, unknown>;
  return missing.size > 0 ? { ok: false, missing: [...missing] } : { ok: true, config: expanded };
}

function readEntries(file: string, errors: string[]): Record<string, unknown>[] {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") errors.push(`${file}: ${(error as Error).message}`);
    return [];
  }
  try {
    const parsed = JSON.parse(text) as { connections?: unknown };
    if (!Array.isArray(parsed?.connections)) throw new Error('expected { "connections": [ … ] }');
    return parsed.connections.filter((entry): entry is Record<string, unknown> => isRecord(entry));
  } catch (error) {
    errors.push(`${file}: ${(error as Error).message}`);
    return [];
  }
}

function toConnection(entry: Record<string, unknown>): Connection | string {
  const id = entry.id as string;
  const { platform, stage, env = "dev", policy = "confirm-writes", config = {} } = entry;
  if (!PLATFORMS.includes(platform as PlatformId)) return `${id}: unknown platform ${JSON.stringify(platform)} (one of ${PLATFORMS.join(", ")})`;
  if (!POLICIES.includes(policy as Policy)) return `${id}: unknown policy ${JSON.stringify(policy)} (one of ${POLICIES.join(", ")})`;
  if (typeof env !== "string" || (stage !== undefined && typeof stage !== "string") || !isRecord(config)) return `${id}: env and stage must be strings, config an object`;
  return { id, platform: platform as PlatformId, ...(stage ? { stage } : {}), env, policy: policy as Policy, config };
}

function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
