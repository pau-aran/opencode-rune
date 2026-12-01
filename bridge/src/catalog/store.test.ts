import { describe, expect, test } from "bun:test";
import { resolvePiCommand } from "../pi/rpc";
import { buildCatalogSnapshot } from "./map";
import { CatalogStore } from "./store";

const emptySnapshot = buildCatalogSnapshot({
  state: { model: undefined, thinkingLevel: "off" },
  models: [],
  commands: [],
});

describe("CatalogStore", () => {
  test("deduplicates concurrent probes, caches within TTL, and refreshes after expiry or invalidation", async () => {
    let clock = 1_000;
    let calls = 0;
    const store = new CatalogStore({
      ttlMs: 10_000,
      now: () => clock,
      probe: async () => {
        calls += 1;
        await Bun.sleep(10);
        return { ...emptySnapshot, commands: [{ name: `call-${calls}` }] };
      },
    });

    const [a, b] = await Promise.all([store.get("/tmp/proj"), store.get("/tmp/proj")]);
    expect(calls).toBe(1);
    expect(a.commands).toEqual([{ name: "call-1" }]);
    expect(b).toBe(a);

    clock += 5_000;
    const c = await store.get("/tmp/proj");
    expect(calls).toBe(1);
    expect(c).toBe(a);

    clock += 6_000;
    const d = await store.get("/tmp/proj");
    expect(calls).toBe(2);
    expect(d.commands).toEqual([{ name: "call-2" }]);

    store.invalidate("/tmp/proj");
    const e = await store.get("/tmp/proj");
    expect(calls).toBe(3);
    expect(e.commands).toEqual([{ name: "call-3" }]);
  });

  test("does not cache failed probes", async () => {
    let attempt = 0;
    const store = new CatalogStore({
      probe: async () => {
        attempt += 1;
        if (attempt === 1) throw new Error("boom");
        return emptySnapshot;
      },
    });

    await expect(store.get("/tmp/proj")).rejects.toThrow("boom");
    await expect(store.get("/tmp/proj")).resolves.toEqual(emptySnapshot);
    expect(attempt).toBe(2);
  });

  test("real Pi catalog is non-empty and matches `pi --list-models` in count", async () => {
    const bin = process.env.PI_RUNE_PI_BIN ?? "pi";
    const resolved = resolvePiCommand(bin, process.cwd(), process.env, ["--offline", "--list-models"]);
    const cli = Bun.spawn([resolved.command, ...resolved.args], {
      cwd: process.cwd(),
      stdout: "pipe",
      stderr: "ignore",
    });
    const [stdout, exitCode, snapshot] = await Promise.all([
      new Response(cli.stdout).text(),
      cli.exited,
      new CatalogStore({ rpc: { args: ["--offline"] } }).get(process.cwd()),
    ]);
    expect(exitCode).toBe(0);

    const lines = stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const headerIndex = lines.findIndex((line) => /^provider\s+model\b/i.test(line));
    expect(headerIndex).toBeGreaterThanOrEqual(0);
    const cliModelCount = lines.slice(headerIndex + 1).length;

    expect(snapshot.models.length).toBeGreaterThan(0);
    expect(snapshot.models.length).toBe(cliModelCount);
    expect(snapshot.providers.length).toBeGreaterThan(0);
    expect(snapshot.agent.id).toBe("pi");
  }, 30_000);
});
