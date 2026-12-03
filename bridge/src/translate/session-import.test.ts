import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSessionContext, parseSessionEntries, type SessionEntry } from "@earendil-works/pi-coding-agent";
import type { components } from "../opencode-api";
import { startBridgeServer } from "../server";
import { activePiBranch, toOpenCodeMessages, transcriptUsage } from "./session-history";
import { buildPiSessionImport } from "./session-import";

type SessionInfo = components["schemas"]["Session.Info"];
type Message = components["schemas"]["Session.Message.Info"];

const SAMPLE_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const SAMPLE_PATCH = [
  "--- a/calc.py",
  "+++ b/calc.py",
  "@@ -1,1 +1,1 @@",
  "-return 1",
  "+return 2",
].join("\n");

function sampleExport(directory: string) {
  const info: SessionInfo = {
    id: "ses_original123",
    projectID: "proj_other",
    title: "Shared debugging session",
    location: { directory: "/other/machine/repo" },
    time: { created: 1_700_000_000_000, updated: 1_700_000_010_000 },
    cost: 0.0125,
    tokens: { input: 100, output: 40, reasoning: 15, cache: { read: 20, write: 5 } },
  };
  const messages: Message[] = [
    {
      type: "user",
      id: "msg_user_1",
      time: { created: 1_700_000_001_000 },
      text: "Check calc.py please",
      files: [{ data: SAMPLE_PNG, mime: "image/png", source: { type: "inline" } }],
    },
    {
      type: "assistant",
      id: "msg_asst_1",
      time: { created: 1_700_000_002_000, completed: 1_700_000_003_000 },
      agent: "pi",
      model: { providerID: "anthropic", id: "claude-sonnet-4", variant: "high" },
      finish: "tool-calls",
      cost: 0.005,
      tokens: { input: 60, output: 20, reasoning: 10, cache: { read: 15, write: 5 } },
      content: [
        { type: "reasoning", text: "Let me update calc.py", time: { created: 1_700_000_002_000, completed: 1_700_000_002_500 } },
        {
          type: "tool",
          id: "call_edit_1",
          name: "edit",
          executed: true,
          time: { created: 1_700_000_002_500, completed: 1_700_000_002_800 },
          state: {
            status: "completed",
            input: { path: "calc.py" },
            content: [{ type: "text", text: "Edited calc.py" }],
            metadata: { files: [{ file: "calc.py", patch: SAMPLE_PATCH, additions: 1, deletions: 1, status: "modified" }] },
          },
        },
        {
          type: "tool",
          id: "call_bash_err",
          name: "bash",
          executed: true,
          time: { created: 1_700_000_002_800, completed: 1_700_000_002_900 },
          state: {
            status: "error",
            input: { command: "false" },
            error: { type: "tool", message: "exit 1" },
            content: [{ type: "text", text: "exit 1" }],
          },
        },
      ],
    },
    {
      type: "assistant",
      id: "msg_asst_2",
      time: { created: 1_700_000_004_000, completed: 1_700_000_005_000 },
      agent: "pi",
      model: { providerID: "anthropic", id: "claude-sonnet-4", variant: "high" },
      finish: "stop",
      cost: 0.0075,
      tokens: { input: 40, output: 20, reasoning: 5, cache: { read: 5, write: 0 } },
      content: [{ type: "text", text: "Updated calc.py to return 2." }],
    },
    {
      type: "idle",
      id: "msg_asst_2_idle",
      time: { created: 1_700_000_005_000 },
      outcome: "succeeded",
    },
    {
      type: "shell",
      id: "msg_shell_1",
      shellID: "msg_shell_1",
      command: "python3 calc.py",
      status: "exited",
      exit: 0,
      time: { created: 1_700_000_006_000, completed: 1_700_000_006_500 },
      output: { output: "2\n", cursor: 2, size: 2, truncated: false },
    },
    {
      type: "compaction",
      id: "msg_compact_1",
      time: { created: 1_700_000_007_000 },
      status: "completed",
      reason: "auto",
      summary: "Updated calc.py and verified output.",
    },
  ];
  return { info, messages, location: { directory } };
}

describe("session import translation", () => {
  test("produces Pi v3 JSONL readable by Pi SessionManager and round-trips to OpenCode messages", () => {
    const payload = sampleExport("/tmp/project-a");
    const built = buildPiSessionImport("ses_imported001", "/tmp/project-a", payload.info, payload.messages);

    // Pi's own parser accepts the generated JSONL and reconstructs LLM context.
    const fileEntries = parseSessionEntries(built.jsonl);
    expect(fileEntries[0]?.type).toBe("session");
    const sessionEntries = fileEntries.filter((e): e is SessionEntry => e.type !== "session");
    const context = buildSessionContext(sessionEntries);
    expect(context.messages.length).toBeGreaterThan(0);

    // Bridge history projection matches the imported transcript and usage.
    const roundTripped = toOpenCodeMessages(activePiBranch(sessionEntries), entry => built.aliases.get(entry.id));
    expect(roundTripped.map(m => m.type)).toEqual(["user", "assistant", "assistant", "idle", "shell", "compaction"]);

    const user = roundTripped[0]!;
    expect(user.type).toBe("user");
    if (user.type === "user") {
      expect(user.id).toBe("msg_user_1");
      expect(user.text).toBe("Check calc.py please");
      expect(user.files).toEqual([{ data: SAMPLE_PNG, mime: "image/png", source: { type: "inline" } }]);
    }

    const firstAssistant = roundTripped[1]!;
    expect(firstAssistant.type).toBe("assistant");
    if (firstAssistant.type === "assistant") {
      expect(firstAssistant.id).toBe("msg_asst_1");
      expect(firstAssistant.finish).toBe("tool-calls");
      expect(firstAssistant.model).toEqual({ providerID: "anthropic", id: "claude-sonnet-4", variant: "high" });
      expect(firstAssistant.content[0]).toMatchObject({ type: "reasoning", text: "Let me update calc.py" });
      expect(firstAssistant.content[1]).toMatchObject({
        type: "tool",
        id: "call_edit_1",
        name: "edit",
        state: {
          status: "completed",
          input: { path: "calc.py" },
          content: [{ type: "text", text: "Edited calc.py" }],
          metadata: { files: [{ file: "calc.py", patch: SAMPLE_PATCH, additions: 1, deletions: 1, status: "modified" }] },
        },
      });
      expect(firstAssistant.content[2]).toMatchObject({
        type: "tool",
        id: "call_bash_err",
        name: "bash",
        state: { status: "error", error: { type: "tool", message: "exit 1" } },
      });
    }

    const usage = transcriptUsage(roundTripped);
    expect(usage.cost).toBeCloseTo(0.0125, 6);
    expect(usage.tokens).toEqual({ input: 100, output: 40, reasoning: 15, cache: { read: 20, write: 5 } });

    const shell = roundTripped[4]!;
    expect(shell).toMatchObject({ type: "shell", id: "msg_shell_1", command: "python3 calc.py", status: "exited", exit: 0 });

    const compaction = roundTripped[5]!;
    expect(compaction).toMatchObject({ type: "compaction", summary: "Updated calc.py and verified output." });
  });
});

describe("POST /api/experimental/session/import", () => {
  test("imports exported JSON into a new session, lists it, and supports re-import and export round-trip", async () => {
    const temp = mkdtempSync(join(tmpdir(), "pi-bridge-import-"));
    const projectDir = join(temp, "project");
    const otherDir = join(temp, "other-project");
    const sessionDir = join(temp, "sessions");
    const stateDir = join(temp, "state");
    mkdirSync(projectDir, { recursive: true });
    mkdirSync(otherDir, { recursive: true });
    mkdirSync(sessionDir, { recursive: true });

    const prevSessionDir = process.env.PI_CODING_AGENT_SESSION_DIR;
    process.env.PI_CODING_AGENT_SESSION_DIR = sessionDir;
    const server = startBridgeServer({
      hostname: "127.0.0.1",
      port: 0,
      version: "test",
      stateDirectory: stateDir,
    });

    try {
      const base = server.url.origin;
      const body = sampleExport(projectDir);

      // 1. Import into projectDir
      const res = await fetch(`${base}/api/experimental/session/import`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(200);
      const { data: imported } = await res.json() as { data: SessionInfo };
      expect(imported.id).toMatch(/^ses_[0-9a-f]{32}$/);
      expect(imported.id).not.toBe(body.info.id);
      expect(imported.title).toBe("Shared debugging session");
      expect(imported.location.directory).toBe(projectDir);
      expect(imported.tokens).toEqual({ input: 100, output: 40, reasoning: 15, cache: { read: 20, write: 5 } });

      // 2. Session appears in GET /api/session and messages are readable
      const listRes = await fetch(`${base}/api/session?location[directory]=${encodeURIComponent(projectDir)}`);
      expect(listRes.status).toBe(200);
      const list = await listRes.json() as { data: SessionInfo[] };
      expect(list.data.map(s => s.id)).toContain(imported.id);

      const infoRes = await fetch(`${base}/api/session/${imported.id}`);
      expect(infoRes.status).toBe(200);
      const { data: exportedInfo } = await infoRes.json() as { data: SessionInfo };

      const msgRes = await fetch(`${base}/api/session/${imported.id}/message?limit=200&order=asc`);
      expect(msgRes.status).toBe(200);
      const { data: exportedMessages } = await msgRes.json() as { data: Message[] };
      expect(exportedMessages.map(m => m.type)).toEqual(["user", "assistant", "assistant", "idle", "shell", "compaction"]);

      // 3. Re-importing the exported payload into another project creates a distinct new session
      const reimportRes = await fetch(`${base}/api/experimental/session/import`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ info: exportedInfo, messages: exportedMessages, location: { directory: otherDir } }),
      });
      expect(reimportRes.status).toBe(200);
      const { data: reimported } = await reimportRes.json() as { data: SessionInfo };
      expect(reimported.id).not.toBe(imported.id);
      expect(reimported.location.directory).toBe(otherDir);
      expect(reimported.title).toBe("Shared debugging session");

      // 4. Rejects invalid requests with 400 InvalidRequestError
      const badShape = await fetch(`${base}/api/experimental/session/import`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ hello: "world" }),
      });
      expect(badShape.status).toBe(400);
      expect((await badShape.json() as { _tag: string })._tag).toBe("InvalidRequestError");

      const relDir = await fetch(`${base}/api/experimental/session/import`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ info: body.info, messages: [], location: { directory: "relative/path" } }),
      });
      expect(relDir.status).toBe(400);
      expect((await relDir.json() as { _tag: string })._tag).toBe("InvalidRequestError");
    } finally {
      await server.stop();
      if (prevSessionDir === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR;
      else process.env.PI_CODING_AGENT_SESSION_DIR = prevSessionDir;
      rmSync(temp, { recursive: true, force: true });
    }
  });
});
