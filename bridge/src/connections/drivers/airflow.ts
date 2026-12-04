// Apache Airflow REST API (v1 and v2) driver.
//
// Config:
//   base_url    — Airflow webserver / API base URL (optional /api/v1 or /api/v2 suffix)
//   api_version — "v1", "v2", or "auto" (default: infer from base_url or probe v2 then v1)
//   token       — Bearer token (optional)
//   username    — Basic auth username (optional, paired with password)
//   password    — Basic auth password (optional)
//   headers     — Extra HTTP headers (optional)
//   timeout_ms  — Per-request timeout in ms (default 30_000)

import type { Driver, DriverContext, DriverRequest, DriverResult } from "../types";
import { fitJsonString, jsonBytes } from "./json-cap";

type ApiVersion = "v1" | "v2";

type AirflowClient = {
  version: ApiVersion;
  request<T = unknown>(method: string, path: string, options?: { query?: Record<string, string | number | undefined>; body?: unknown; accept?: string }): Promise<T>;
};

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_LIMIT = 50;
// A task log larger than this many UTF-8 bytes of JSON comes back as its end (where a failure shows).
const MAX_LOG_BYTES = 64_000;

export const airflowDriver: Driver = {
  async run(request: DriverRequest, context: DriverContext): Promise<DriverResult> {
    try {
      const client = await createClient(request.config, context);
      switch (request.op) {
        case "test": return { ok: true, data: await runTest(client) };
        case "inspect": return { ok: true, data: await runInspect(client, request.args) };
        case "pull": return { ok: true, data: await runPull(client, request.args) };
        case "push": return { ok: true, data: await runPush(client, request.args) };
      }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
};

async function createClient(config: Record<string, unknown>, context: DriverContext): Promise<AirflowClient> {
  const rawBase = typeof config.base_url === "string" ? config.base_url.trim() : "";
  if (!rawBase) throw new Error("Missing config.base_url");

  const stripped = rawBase.replace(/\/+$/, "");
  const suffixMatch = stripped.match(/\/api\/(v[12])$/);
  const baseUrl = suffixMatch ? stripped.slice(0, -suffixMatch[0].length) : stripped;

  const configuredVersion = typeof config.api_version === "string" ? config.api_version.trim().toLowerCase() : "auto";
  if (configuredVersion !== "auto" && configuredVersion !== "v1" && configuredVersion !== "v2") {
    throw new Error(`Invalid config.api_version ${JSON.stringify(config.api_version)}; expected "v1", "v2", or "auto".`);
  }

  const headers = buildHeaders(config);
  const timeoutMs = typeof config.timeout_ms === "number" && config.timeout_ms > 0 ? config.timeout_ms : DEFAULT_TIMEOUT_MS;

  const send = async <T = unknown>(
    version: ApiVersion,
    method: string,
    path: string,
    options: { query?: Record<string, string | number | undefined>; body?: unknown; accept?: string } = {},
  ): Promise<T> => {
    const url = new URL(`${baseUrl}/api/${version}${path}`);
    if (options.query) {
      for (const [key, value] of Object.entries(options.query)) {
        if (value !== undefined) url.searchParams.set(key, String(value));
      }
    }
    const reqHeaders: Record<string, string> = {
      accept: options.accept ?? "application/json",
      ...headers,
    };
    let body: string | undefined;
    if (options.body !== undefined) {
      reqHeaders["content-type"] = "application/json";
      body = JSON.stringify(options.body);
    }
    const signal = combineSignals(context.signal, timeoutMs);
    const response = await fetch(url, { method, headers: reqHeaders, body, signal, redirect: "error" });
    const contentType = response.headers.get("content-type") ?? "";
    const text = await response.text();
    const parsed = contentType.includes("application/json") && text ? safeJsonParse(text) : undefined;
    if (!response.ok) {
      const detail = extractHttpError(parsed, text, response.status);
      throw new AirflowHttpError(response.status, `${method} ${url.pathname} failed (${response.status}): ${detail}`);
    }
    if (parsed !== undefined) return parsed as T;
    if (!text) return undefined as T;
    return text as T;
  };

  let version: ApiVersion;
  if (configuredVersion === "v1" || configuredVersion === "v2") {
    version = configuredVersion;
  } else if (suffixMatch) {
    version = suffixMatch[1] as ApiVersion;
  } else {
    version = await detectApiVersion(send);
  }

  return {
    version,
    request: (method, path, options) => send(version, method, path, options),
  };
}

async function detectApiVersion(
  send: <T = unknown>(version: ApiVersion, method: string, path: string) => Promise<T>,
): Promise<ApiVersion> {
  try {
    await send("v2", "GET", "/version");
    return "v2";
  } catch (error) {
    if (error instanceof AirflowHttpError && (error.status === 404 || error.status === 405)) {
      await send("v1", "GET", "/version");
      return "v1";
    }
    throw error;
  }
}

async function runTest(client: AirflowClient): Promise<unknown> {
  const version = await client.request("GET", "/version");
  const healthPath = client.version === "v2" ? "/monitor/health" : "/health";
  let health: unknown;
  try {
    health = await client.request("GET", healthPath);
  } catch (error) {
    if (!(error instanceof AirflowHttpError && error.status === 404)) throw error;
  }
  return { api_version: client.version, version, ...(health !== undefined ? { health } : {}) };
}

async function runInspect(client: AirflowClient, args: Record<string, unknown>): Promise<unknown> {
  const limit = positiveInt(args.limit, DEFAULT_LIMIT);
  const target = typeof args.target === "string" ? args.target.trim().replace(/^\/+|\/+$/g, "") : "";
  if (!target) {
    return client.request("GET", "/dags", { query: { limit } });
  }
  const parts = target.split("/").filter(Boolean);
  // "<dag_id>/<dag_run_id>" or "<dag_id>/runs/<dag_run_id>"
  if (parts.length === 2 || (parts.length === 3 && parts[1] === "runs")) {
    const dagId = parts[0]!;
    const runId = parts.length === 2 ? parts[1]! : parts[2]!;
    const [run, taskInstances] = await Promise.all([
      client.request("GET", `/dags/${enc(dagId)}/dagRuns/${enc(runId)}`),
      client.request("GET", `/dags/${enc(dagId)}/dagRuns/${enc(runId)}/taskInstances`, { query: { limit } }),
    ]);
    return { run, task_instances: taskInstances };
  }
  if (parts.length !== 1) {
    throw new Error(`Unsupported Airflow inspect target ${JSON.stringify(target)}; expected <dag_id> or <dag_id>/<dag_run_id>.`);
  }
  const dagId = parts[0]!;
  const [dag, tasks, recentRuns] = await Promise.all([
    client.request("GET", `/dags/${enc(dagId)}`),
    client.request("GET", `/dags/${enc(dagId)}/tasks`),
    client.request("GET", `/dags/${enc(dagId)}/dagRuns`, { query: { limit, order_by: "-start_date" } }),
  ]);
  return { dag, tasks, recent_runs: recentRuns };
}

async function runPull(client: AirflowClient, args: Record<string, unknown>): Promise<unknown> {
  const limit = positiveInt(args.limit, DEFAULT_LIMIT);
  const raw = typeof args.resource === "string" && args.resource.trim()
    ? args.resource.trim()
    : typeof args.query === "string" && args.query.trim()
      ? args.query.trim()
      : "";
  if (!raw) {
    throw new Error("Airflow pull needs resource: runs/<dag_id>[/<run_id>], logs/<dag_id>/<run_id>/<task_id>[/<try>], or xcom/<dag_id>/<run_id>/<task_id>[/<key>].");
  }
  const parts = raw.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
  const kind = parts[0]!;

  if (kind === "logs") {
    if (parts.length < 4 || parts.length > 5) {
      throw new Error("Airflow logs resource must be logs/<dag_id>/<dag_run_id>/<task_id>[/<try_number>].");
    }
    const [, dagId, runId, taskId, tryRaw] = parts;
    const tryNumber = tryRaw ? positiveInt(Number(tryRaw), 1) : 1;
    const log = await client.request("GET", `/dags/${enc(dagId!)}/dagRuns/${enc(runId!)}/taskInstances/${enc(taskId!)}/logs/${tryNumber}`, {
      accept: "application/json, text/plain;q=0.9",
    });
    return { dag_id: dagId, dag_run_id: runId, task_id: taskId, try_number: tryNumber, ...capLog(log) };
  }

  if (kind === "xcom") {
    if (parts.length < 4 || parts.length > 5) {
      throw new Error("Airflow xcom resource must be xcom/<dag_id>/<dag_run_id>/<task_id>[/<xcom_key>].");
    }
    const [, dagId, runId, taskId, key] = parts;
    const base = `/dags/${enc(dagId!)}/dagRuns/${enc(runId!)}/taskInstances/${enc(taskId!)}/xcomEntries`;
    if (key) return client.request("GET", `${base}/${enc(key)}`);
    return client.request("GET", base, { query: { limit } });
  }

  if (kind === "runs" || kind === "history") {
    if (parts.length === 2) {
      return client.request("GET", `/dags/${enc(parts[1]!)}/dagRuns`, { query: { limit, order_by: "-start_date" } });
    }
    if (parts.length === 3) {
      const [, dagId, runId] = parts;
      const [run, taskInstances] = await Promise.all([
        client.request("GET", `/dags/${enc(dagId!)}/dagRuns/${enc(runId!)}`),
        client.request("GET", `/dags/${enc(dagId!)}/dagRuns/${enc(runId!)}/taskInstances`, { query: { limit } }),
      ]);
      return { run, task_instances: taskInstances };
    }
    throw new Error("Airflow runs/history resource must be runs/<dag_id>[/<dag_run_id>].");
  }

  // Also accept "<dag_id>/runs" or "<dag_id>/runs/<dag_run_id>"
  if (parts.length >= 2 && parts[1] === "runs") {
    if (parts.length === 2) {
      return client.request("GET", `/dags/${enc(parts[0]!)}/dagRuns`, { query: { limit, order_by: "-start_date" } });
    }
    if (parts.length === 3) {
      const [dagId, , runId] = parts;
      const [run, taskInstances] = await Promise.all([
        client.request("GET", `/dags/${enc(dagId!)}/dagRuns/${enc(runId!)}`),
        client.request("GET", `/dags/${enc(dagId!)}/dagRuns/${enc(runId!)}/taskInstances`, { query: { limit } }),
      ]);
      return { run, task_instances: taskInstances };
    }
  }

  throw new Error(`Unsupported Airflow pull resource ${JSON.stringify(raw)}; expected runs/..., history/..., logs/..., or xcom/....`);
}

async function runPush(client: AirflowClient, args: Record<string, unknown>): Promise<unknown> {
  const action = typeof args.action === "string" ? args.action.trim().toLowerCase() : "";
  const dryRun = args.dry_run === true;
  const payload = normalizePayload(args.payload);
  const dagId = typeof payload.dag_id === "string" ? payload.dag_id.trim() : "";
  if (!dagId) throw new Error(`Airflow push ${JSON.stringify(action)} requires payload.dag_id (or a string payload with the DAG id).`);

  switch (action) {
    case "trigger":
    case "trigger_dag": {
      const body = pickFields(payload, ["conf", "logical_date", "dag_run_id", "note"]);
      // Airflow 3's TriggerDAGRunPostBody requires the nullable logical_date field.
      if (client.version === "v2" && body.logical_date === undefined) body.logical_date = null;
      if (dryRun) {
        const dag = await client.request<Record<string, unknown>>("GET", `/dags/${enc(dagId)}`);
        return { dry_run: true, action: "trigger_dag", dag_id: dagId, is_paused: dag.is_paused, body };
      }
      return client.request("POST", `/dags/${enc(dagId)}/dagRuns`, { body });
    }
    case "pause":
    case "pause_dag":
    case "unpause":
    case "unpause_dag": {
      const defaultPaused = action.startsWith("pause");
      const isPaused = typeof payload.is_paused === "boolean" ? payload.is_paused : defaultPaused;
      if (dryRun) {
        const dag = await client.request<Record<string, unknown>>("GET", `/dags/${enc(dagId)}`);
        return { dry_run: true, action: isPaused ? "pause_dag" : "unpause_dag", dag_id: dagId, current_is_paused: dag.is_paused, next_is_paused: isPaused };
      }
      return client.request("PATCH", `/dags/${enc(dagId)}`, { body: { is_paused: isPaused } });
    }
    case "clear":
    case "clear_task_instances": {
      const body = {
        ...pickFields(payload, [
          "dag_run_id",
          "task_ids",
          "start_date",
          "end_date",
          "include_downstream",
          "include_upstream",
          "include_future",
          "include_past",
          "only_failed",
          "only_running",
          "reset_dag_runs",
        ]),
        dry_run: dryRun,
      };
      return client.request("POST", `/dags/${enc(dagId)}/clearTaskInstances`, { body });
    }
    default:
      throw new Error(`Unsupported Airflow push action ${JSON.stringify(action)}; expected trigger_dag, pause_dag, unpause_dag, or clear_task_instances.`);
  }
}

function buildHeaders(config: Record<string, unknown>): Record<string, string> {
  const headers: Record<string, string> = {};
  if (config.headers && typeof config.headers === "object" && !Array.isArray(config.headers)) {
    for (const [key, value] of Object.entries(config.headers as Record<string, unknown>)) {
      if (typeof value === "string") headers[key] = value;
    }
  }
  const hasAuth = Object.keys(headers).some((key) => key.toLowerCase() === "authorization");
  if (!hasAuth) {
    if (typeof config.token === "string" && config.token) {
      headers.authorization = `Bearer ${config.token}`;
    } else if (typeof config.username === "string" && config.username) {
      const password = typeof config.password === "string" ? config.password : "";
      headers.authorization = `Basic ${Buffer.from(`${config.username}:${password}`).toString("base64")}`;
    }
  }
  return headers;
}

function normalizePayload(payload: unknown): Record<string, unknown> {
  if (typeof payload === "string" && payload.trim()) return { dag_id: payload.trim() };
  if (payload && typeof payload === "object" && !Array.isArray(payload)) return payload as Record<string, unknown>;
  return {};
}

function pickFields(source: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const key of keys) {
    if (source[key] !== undefined) result[key] = source[key];
  }
  return result;
}

function positiveInt(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback;
}

function combineSignals(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function enc(segment: string): string {
  if (segment === "." || segment === "..") throw new Error("Airflow IDs cannot be URL dot segments.");
  return encodeURIComponent(segment);
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function extractHttpError(parsed: unknown, text: string, status: number): string {
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const record = parsed as Record<string, unknown>;
    if (typeof record.detail === "string") return record.detail;
    if (typeof record.title === "string") return record.title;
    if (typeof record.message === "string") return record.message;
  }
  return text.trim().slice(0, 500) || `HTTP ${status}`;
}

class AirflowHttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function capLog(log: unknown): Record<string, unknown> {
  const text = typeof log === "string" ? log : (JSON.stringify(log) ?? "");
  if (jsonBytes(log) <= MAX_LOG_BYTES) return { log };
  const wrapper = { log: "", log_truncated: true, log_bytes: Buffer.byteLength(text) };
  // The wrapper's empty `""` already counts the quotes `fitJsonString` budgets for.
  return { ...wrapper, log: fitJsonString(text, MAX_LOG_BYTES - jsonBytes(wrapper) + 2, "tail") };
}
