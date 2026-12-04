import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditFile } from "./policy";
import { createConnections, type PushReply } from "./routes";
import type { Catalog } from "./types";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

const catalog: Catalog = {
  postgres: {
    label: "Postgres",
    fields: [],
    dryRun: true,
    driver: { kind: "ts", load: async () => ({ run: async (request) => ({ ok: true, data: request.op === "push" ? (request.args.dry_run ? "plan" : "written") : request.args }) }) },
  },
};

async function start() {
  const root = await mkdtemp(join(tmpdir(), "pi-rune-connections-test-"));
  const state = join(root, "state");
  const cwd = join(root, "repo");
  await mkdir(join(cwd, ".pi-rune"), { recursive: true });
  await mkdir(state, { recursive: true });
  await writeFile(join(state, "connections.json"), JSON.stringify({ connections: [
    { id: "pg", platform: "postgres", env: "prod", config: { host: "db" } },
  ] }));
  await writeFile(join(cwd, ".pi-rune", "connections.json"), JSON.stringify({ connections: [
    { id: "ro", platform: "postgres", policy: "full" },
  ] }));
  const connections = createConnections(state, catalog);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, server) {
      const url = new URL(request.url);
      const route = connections.routes.find(({ method, pattern }) => method === request.method && pattern.test(url));
      return route ? route.handle(request, server as never) : new Response("no", { status: 404 });
    },
  });
  cleanups.push(() => rm(root, { recursive: true, force: true }), () => server.stop(true), () => connections.close());
  const sessionID = "ses_connections_test";
  const headers = { authorization: `Bearer ${connections.agentEnv(sessionID).PI_RUNE_CONNECTIONS_TOKEN}`, "x-pi-rune-session": sessionID };
  const post = async <T>(path: string, body: unknown, as = headers) => {
    const response = await fetch(`${server.url.origin}/pi-rune/connections/${path}`, { method: "POST", headers: as, body: JSON.stringify(body) });
    return { status: response.status, body: (await response.json()) as T };
  };
  return { state, cwd, post, connections };
}

test("agent routes need the session's token", async () => {
  const { cwd, post, connections } = await start();
  const forged = { authorization: `Bearer ${connections.agentEnv("ses_other").PI_RUNE_CONNECTIONS_TOKEN}`, "x-pi-rune-session": "ses_connections_test" };
  expect((await post("list", { cwd }, forged)).status).toBe(401);
  expect(connections.isAgentRequest(new URL("http://x/pi-rune/connections/list"))).toBe(true);
});

test("list shows connections without their config; run reaches the driver", async () => {
  const { cwd, post } = await start();
  const listed = await post<{ connections: unknown[] }>("list", { cwd });
  expect(listed.body.connections).toEqual([
    { id: "pg", platform: "postgres", env: "prod", policy: "confirm-writes", capabilities: ["test", "inspect", "pull", "push", "dry_run"] },
    { id: "ro", platform: "postgres", env: "dev", policy: "read-only", policy_note: expect.stringContaining("only in the workspace"), capabilities: ["test", "inspect", "pull", "dry_run"] },
  ]);
  expect((await post("run", { cwd, connection: "ro", op: "inspect", args: { target: "public" } })).body).toEqual({
    ok: true, data: { policy_note: expect.stringContaining("only in the workspace"), data: { target: "public" } },
  });
  expect((await post<{ ok: boolean }>("run", { cwd, connection: "nope", op: "pull" })).body.ok).toBe(false);
});

test("a confirm-writes push asks, then runs what was shown once approved", async () => {
  const { state, cwd, post } = await start();
  const asked = await post<PushReply>("push", { cwd, connection: "pg", action: "sql", payload: "DELETE FROM t" });
  if (asked.body.type !== "confirm") throw new Error(`expected a question, got ${JSON.stringify(asked.body)}`);
  expect(asked.body.title).toContain("[prod]");
  expect(asked.body.message).toContain("DELETE FROM t");
  expect(asked.body.message).toContain("plan");
  const done = await post<PushReply>("confirm", { cwd, id: asked.body.id, approved: true });
  expect(done.body).toEqual({ type: "done", result: { ok: true, data: "written" } });
  expect(await readFile(auditFile(state), "utf8")).toContain('"connection":"pg"');
  expect((await post<PushReply>("confirm", { cwd, id: asked.body.id, approved: true })).body.type).toBe("denied");
});

test("a declined push writes nothing; read-only denies without asking", async () => {
  const { state, cwd, post } = await start();
  const asked = await post<PushReply>("push", { cwd, connection: "pg", action: "sql", payload: "DELETE FROM t" });
  if (asked.body.type !== "confirm") throw new Error("expected a question");
  expect((await post<PushReply>("confirm", { cwd, id: asked.body.id, approved: false })).body).toEqual({ type: "declined" });
  expect((await post<PushReply>("push", { cwd, connection: "ro", action: "sql", payload: "x" })).body.type).toBe("denied");
  expect(await Bun.file(auditFile(state)).exists()).toBe(false);
});
