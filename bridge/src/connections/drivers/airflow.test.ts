import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gatedPush, auditFile } from "../policy";
import { runDriver } from "../runner";
import type { Connection } from "../types";

type RecordedRequest = { method: string; path: string; query: string; auth: string | null; body: unknown };

const servers: Array<ReturnType<typeof Bun.serve>> = [];
const dirs: string[] = [];

afterEach(() => {
  while (servers.length) servers.pop()?.stop(true);
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function startFakeAirflow(mode: "v1" | "v2") {
  const seen: RecordedRequest[] = [];
  const prefix = `/api/${mode}`;
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const text = req.method === "GET" || req.method === "HEAD" ? "" : await req.text();
      const body = text ? JSON.parse(text) : undefined;
      seen.push({ method: req.method, path: url.pathname, query: url.search, auth: req.headers.get("authorization"), body });

      if (!url.pathname.startsWith(prefix)) {
        return Response.json({ detail: "Not Found" }, { status: 404 });
      }
      const sub = url.pathname.slice(prefix.length);

      if (req.method === "GET" && sub === "/version") {
        return Response.json({ version: mode === "v2" ? "3.0.1" : "2.10.3", git_version: "abc123" });
      }
      if (req.method === "GET" && (sub === "/monitor/health" || sub === "/health")) {
        return Response.json({ scheduler: { status: "healthy" } });
      }
      if (req.method === "GET" && sub === "/dags") {
        return Response.json({ dags: [{ dag_id: "etl_daily", is_paused: false }], total_entries: 1 });
      }
      if (req.method === "GET" && sub === "/dags/etl_daily") {
        return Response.json({ dag_id: "etl_daily", is_paused: false, owners: ["data"] });
      }
      if (req.method === "GET" && sub === "/dags/etl_daily/tasks") {
        return Response.json({ tasks: [{ task_id: "extract" }, { task_id: "load" }], total_entries: 2 });
      }
      if (req.method === "GET" && sub === "/dags/etl_daily/dagRuns") {
        return Response.json({
          dag_runs: [{ dag_run_id: "manual__2025-01-01T00:00:00+00:00", state: "success" }],
          total_entries: 1,
        });
      }
      if (req.method === "GET" && sub === `/dags/etl_daily/dagRuns/${encodeURIComponent("manual__2025-01-01T00:00:00+00:00")}`) {
        return Response.json({ dag_run_id: "manual__2025-01-01T00:00:00+00:00", state: "success" });
      }
      if (req.method === "GET" && sub === `/dags/etl_daily/dagRuns/${encodeURIComponent("manual__2025-01-01T00:00:00+00:00")}/taskInstances`) {
        return Response.json({ task_instances: [{ task_id: "extract", state: "success" }], total_entries: 1 });
      }
      if (req.method === "GET" && sub === "/dags/etl_daily/dagRuns/run_1/taskInstances/extract/logs/1") {
        return new Response("INFO - extracted 42 rows\n", { headers: { "content-type": "text/plain" } });
      }
      if (req.method === "GET" && sub === "/dags/etl_daily/dagRuns/run_1/taskInstances/extract/logs/2") {
        return Response.json({ content: "INFO - retry 2 ok", continuation_token: null });
      }
      if (req.method === "GET" && sub === "/dags/etl_daily/dagRuns/run_1/taskInstances/extract/xcomEntries") {
        return Response.json({ xcom_entries: [{ key: "row_count", value: "42" }], total_entries: 1 });
      }
      if (req.method === "GET" && sub === "/dags/etl_daily/dagRuns/run_1/taskInstances/extract/xcomEntries/row_count") {
        return Response.json({ key: "row_count", value: "42" });
      }
      if (req.method === "POST" && sub === "/dags/etl_daily/dagRuns") {
        return Response.json({ dag_id: "etl_daily", dag_run_id: "manual__triggered", state: "queued", conf: (body as Record<string, unknown>)?.conf ?? {} });
      }
      if (req.method === "PATCH" && sub === "/dags/etl_daily") {
        return Response.json({ dag_id: "etl_daily", is_paused: (body as Record<string, unknown>)?.is_paused });
      }
      if (req.method === "POST" && sub === "/dags/etl_daily/clearTaskInstances") {
        return Response.json({ task_instances: [{ task_id: "extract", state: null }], dry_run: (body as Record<string, unknown>)?.dry_run });
      }
      return Response.json({ detail: `Unhandled ${req.method} ${sub}` }, { status: 404 });
    },
  });
  servers.push(server);
  return { url: `http://127.0.0.1:${server.port}`, seen };
}

function conn(baseUrl: string, extra: Record<string, unknown> = {}, policy: Connection["policy"] = "confirm-writes"): Connection {
  return { id: "airflow-dev", platform: "airflow", env: "dev", policy, config: { base_url: baseUrl, ...extra } };
}

describe("airflow driver", () => {
  test("auto-detects v2 and v1 REST APIs and sends Bearer or Basic auth", async () => {
    const v2 = startFakeAirflow("v2");
    const r2 = await runDriver(conn(v2.url, { token: "secret-tok" }), "test", {}, { cwd: tmpdir(), env: {} });
    expect(r2).toEqual({
      ok: true,
      data: { api_version: "v2", version: { version: "3.0.1", git_version: "abc123" }, health: { scheduler: { status: "healthy" } } },
    });
    expect(v2.seen[0]?.auth).toBe("Bearer secret-tok");

    const v1 = startFakeAirflow("v1");
    const r1 = await runDriver(conn(v1.url, { username: "admin", password: "pw" }), "test", {}, { cwd: tmpdir(), env: {} });
    expect(r1).toEqual({
      ok: true,
      data: { api_version: "v1", version: { version: "2.10.3", git_version: "abc123" }, health: { scheduler: { status: "healthy" } } },
    });
    expect(v1.seen.some((req) => req.path === "/api/v2/version")).toBe(true);
    expect(v1.seen.find((req) => req.path === "/api/v1/version")?.auth).toBe(`Basic ${Buffer.from("admin:pw").toString("base64")}`);
  });

  test("inspects DAGs, a single DAG with tasks/runs, and a specific DAG run with encoded IDs", async () => {
    const af = startFakeAirflow("v2");
    const c = conn(af.url, { api_version: "v2" });

    const list = await runDriver(c, "inspect", { limit: 10 }, { cwd: tmpdir(), env: {} });
    expect(list.ok).toBe(true);
    expect((list as { ok: true; data: { dags: unknown[] } }).data.dags).toHaveLength(1);
    expect(af.seen[0]?.query).toBe("?limit=10");

    const dag = await runDriver(c, "inspect", { target: "etl_daily", limit: 5 }, { cwd: tmpdir(), env: {} });
    expect(dag.ok).toBe(true);
    const dagData = (dag as { ok: true; data: Record<string, unknown> }).data;
    expect(dagData.dag).toEqual({ dag_id: "etl_daily", is_paused: false, owners: ["data"] });
    expect((dagData.tasks as { tasks: unknown[] }).tasks).toHaveLength(2);
    expect((dagData.recent_runs as { dag_runs: unknown[] }).dag_runs).toHaveLength(1);

    const run = await runDriver(c, "inspect", { target: "etl_daily/manual__2025-01-01T00:00:00+00:00" }, { cwd: tmpdir(), env: {} });
    expect(run.ok).toBe(true);
    expect(((run as { ok: true; data: { task_instances: { task_instances: unknown[] } } }).data).task_instances.task_instances).toHaveLength(1);
  });

  test("pulls run history, task logs (text & JSON), and XCom entries", async () => {
    const af = startFakeAirflow("v1");
    const c = conn(`${af.url}/api/v1`);

    const runs = await runDriver(c, "pull", { resource: "runs/etl_daily", limit: 20 }, { cwd: tmpdir(), env: {} });
    expect(runs.ok).toBe(true);
    expect(((runs as { ok: true; data: { dag_runs: unknown[] } }).data).dag_runs).toHaveLength(1);

    const logText = await runDriver(c, "pull", { resource: "logs/etl_daily/run_1/extract" }, { cwd: tmpdir(), env: {} });
    expect(logText).toEqual({
      ok: true,
      data: { dag_id: "etl_daily", dag_run_id: "run_1", task_id: "extract", try_number: 1, log: "INFO - extracted 42 rows\n" },
    });

    const logJson = await runDriver(c, "pull", { resource: "logs/etl_daily/run_1/extract/2" }, { cwd: tmpdir(), env: {} });
    expect(logJson).toEqual({
      ok: true,
      data: { dag_id: "etl_daily", dag_run_id: "run_1", task_id: "extract", try_number: 2, log: { content: "INFO - retry 2 ok", continuation_token: null } },
    });

    const xcomAll = await runDriver(c, "pull", { resource: "xcom/etl_daily/run_1/extract" }, { cwd: tmpdir(), env: {} });
    expect(xcomAll).toEqual({ ok: true, data: { xcom_entries: [{ key: "row_count", value: "42" }], total_entries: 1 } });

    const xcomKey = await runDriver(c, "pull", { resource: "xcom/etl_daily/run_1/extract/row_count" }, { cwd: tmpdir(), env: {} });
    expect(xcomKey).toEqual({ ok: true, data: { key: "row_count", value: "42" } });
  });

  test("pushes trigger_dag, pause_dag, and clear_task_instances with dry_run and policy gate", async () => {
    const af = startFakeAirflow("v2");
    const stateDir = mkdtempSync(join(tmpdir(), "airflow-audit-"));
    dirs.push(stateDir);
    const c = conn(af.url, { api_version: "v2" }, "confirm-writes");

    let prompted = "";
    const trigger = await gatedPush(
      c,
      { action: "trigger_dag", payload: { dag_id: "etl_daily", conf: { backfill: true } }, dryRun: false },
      {
        cwd: tmpdir(),
        env: {},
        stateDirectory: stateDir,
        sessionID: "ses_af",
        confirm: async (prompt) => {
          prompted = prompt.message;
          return true;
        },
      },
    );
    expect(trigger.type).toBe("done");
    expect(prompted).toContain("Dry run:");
    expect(prompted).toContain("trigger_dag");
    expect((trigger as { type: "done"; result: { ok: true; data: { dag_run_id: string } } }).result.data.dag_run_id).toBe("manual__triggered");

    const pause = await runDriver(c, "push", { action: "pause_dag", payload: "etl_daily", dry_run: false }, { cwd: tmpdir(), env: {} });
    expect(pause).toEqual({ ok: true, data: { dag_id: "etl_daily", is_paused: true } });

    const clearDry = await runDriver(
      c,
      "push",
      { action: "clear_task_instances", payload: { dag_id: "etl_daily", task_ids: ["extract"] }, dry_run: true },
      { cwd: tmpdir(), env: {} },
    );
    expect(clearDry).toEqual({ ok: true, data: { task_instances: [{ task_id: "extract", state: null }], dry_run: true } });

    const auditLines = readFileSync(auditFile(stateDir), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    expect(auditLines).toHaveLength(1);
    expect(auditLines[0]).toMatchObject({ connection: "airflow-dev", platform: "airflow", action: "trigger_dag", ok: true });
  });

  test("reports clear errors on missing fields, unknown actions, and HTTP failures", async () => {
    const af = startFakeAirflow("v2");
    const c = conn(af.url, { api_version: "v2" });

    const badAction = await runDriver(c, "push", { action: "drop_db", payload: { dag_id: "etl_daily" } }, { cwd: tmpdir(), env: {} });
    expect(badAction.ok).toBe(false);
    expect((badAction as { ok: false; error: string }).error).toContain("Unsupported Airflow push action");

    const missingDag = await runDriver(c, "inspect", { target: "does_not_exist" }, { cwd: tmpdir(), env: {} });
    expect(missingDag.ok).toBe(false);
    expect((missingDag as { ok: false; error: string }).error).toContain("404");
  });
});
