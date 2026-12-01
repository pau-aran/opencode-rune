import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PiPoolCapacityError, PiProcessPool } from "./index";

function isolatedPoolOptions(cwd: string) {
  return {
    env: { ...process.env, PI_CODING_AGENT_DIR: join(cwd, "agent") },
    sessionDir: cwd,
    maxProcesses: 1,
    args: ["--offline", "--no-extensions"],
  };
}

test("real Pi pool reuses concurrent acquisitions, evicts for capacity, and resumes persisted history", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-rune-pool-"));
  const pool = new PiProcessPool(isolatedPoolOptions(cwd));
  try {
    const path = join(cwd, "session.jsonl");
    const timestamp = "2026-03-01T10:00:00Z";
    await writeFile(path, [
      { type: "session", version: 3, id: "ses_resume", cwd, timestamp },
      { type: "message", id: "00112233", parentId: null, timestamp, message: { role: "user", content: "previous turn", timestamp: Date.parse(timestamp) } },
    ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
    const [session, sameSession] = await Promise.all([pool.acquire("ses_resume", cwd), pool.acquire("ses_resume", cwd)]);
    expect(sameSession).toBe(session);
    expect(await session.ready).toMatchObject({ sessionId: "ses_resume", sessionFile: path });
    await session.request({ type: "set_session_name", name: "renamed before eviction" });
    const other = await pool.acquire("ses_other", cwd);
    expect(await session.exited).toBeUndefined();
    expect((await other.ready).sessionId).toBe("ses_other");
    const resumed = await pool.acquire("ses_resume", cwd);
    expect(await resumed.ready).toMatchObject({ sessionId: "ses_resume", sessionFile: path, sessionName: "renamed before eviction" });
    expect((await resumed.request({ type: "get_messages" })).data.messages).toContainEqual(expect.objectContaining({ role: "user", content: "previous turn" }));
  } finally {
    await pool.close();
    await rm(cwd, { recursive: true, force: true });
  }
}, 20_000);

test("real Pi pool protects an active run through agent_settled, then closes it on idle timeout", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-rune-pool-"));
  const extension = join(cwd, "run.ts");
  await writeFile(extension, `export default (pi) => {
    pi.registerProvider("pool-fixture", {
      api: "openai-completions", baseUrl: "http://127.0.0.1:1", apiKey: "fixture",
      models: [{ id: "fixture", name: "Fixture", reasoning: false, input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 1024 }],
    });
    pi.on("agent_start", (_, ctx) => { ctx.abort(); });
    pi.on("agent_settled", async (_, ctx) => { await ctx.ui.confirm("settle run", "release"); });
  };`);
  const pool = new PiProcessPool({
    ...isolatedPoolOptions(cwd), idleMs: 100,
    args: ["--offline", "--no-extensions", "-e", extension, "--provider", "pool-fixture", "--model", "fixture"],
  });
  try {
    const session = await pool.acquire("ses_busy", cwd);
    const settleGate = Promise.withResolvers<string>();
    const seen: string[] = [];
    session.onEvent((event) => {
      seen.push(event.type);
      if (event.type === "extension_ui_request" && event.method === "confirm") settleGate.resolve(event.id);
    });
    expect((await session.request({ type: "prompt", message: "abort before any provider call" })).data.disposition).toBe("started");
    const id = await settleGate.promise;
    expect(seen).toContain("agent_start");
    expect(seen).toContain("agent_end");
    await Bun.sleep(200);
    await expect(pool.acquire("ses_other", cwd)).rejects.toBeInstanceOf(PiPoolCapacityError);
    await session.sendExtensionUIResponse({ type: "extension_ui_response", id, confirmed: true });
    expect(await session.exited).toBeUndefined();
    expect(seen).toContain("agent_settled");
  } finally {
    await pool.close();
    await rm(cwd, { recursive: true, force: true });
  }
}, 20_000);
