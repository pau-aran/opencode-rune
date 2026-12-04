import { afterEach, describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { gatedPush } from "../policy";
import { runDriver } from "../runner";
import type { Connection } from "../types";

const servers: Array<ReturnType<typeof Bun.serve>> = [];

afterEach(() => {
  while (servers.length) servers.pop()?.stop(true);
});

// Tiny newline-delimited JSON-RPC 2.0 MCP server run under `bun -e`.
const STDIO_MCP_SERVER = `
const TOOLS = [
  { name: "echo", description: "Echo input", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
  { name: "delete_item", description: "Delete an item", inputSchema: { type: "object" }, annotations: { readOnlyHint: false, destructiveHint: true } },
  { name: "boom", description: "Always fails", inputSchema: { type: "object" } },
];
const RESOURCES = [{ uri: "file:///readme.md", name: "readme.md", mimeType: "text/markdown" }];
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  for (let nl = buf.indexOf("\\n"); nl !== -1; nl = buf.indexOf("\\n")) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.id === undefined) continue;
    let result;
    if (msg.method === "initialize") {
      // Emit a server notification before the response to ensure the client ignores notifications.
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/message", params: { level: "info", data: "boot" } }) + "\\n");
      result = { protocolVersion: "2025-03-26", capabilities: { tools: {}, resources: {} }, serverInfo: { name: "tiny-stdio", version: "0.1.0" } };
    } else if (msg.method === "tools/list") {
      result = { tools: TOOLS };
    } else if (msg.method === "resources/list") {
      result = { resources: RESOURCES };
    } else if (msg.method === "resources/read") {
      result = { contents: [{ uri: msg.params.uri, text: "# Hello from MCP" }] };
    } else if (msg.method === "tools/call") {
      if (msg.params.name === "boom") {
        result = { isError: true, content: [{ type: "text", text: "kaboom" }] };
      } else {
        result = { content: [{ type: "text", text: JSON.stringify({ tool: msg.params.name, args: msg.params.arguments }) }] };
      }
    } else {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found" } }) + "\\n");
      continue;
    }
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n");
  }
});
`;

function stdioConn(policy: Connection["policy"] = "confirm-writes"): Connection {
  return {
    id: "mcp-local",
    platform: "mcp",
    env: "dev",
    policy,
    config: { command: process.execPath, args: ["-e", STDIO_MCP_SERVER], read_tools: ["echo", "delete_item"] },
  };
}

function startFakeHttpMcp(mode: "json" | "sse") {
  const seen: Array<{ method: string; sessionId: string | null; auth: string | null; rpcMethod?: string }> = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const auth = req.headers.get("authorization");
      const sessionId = req.headers.get("mcp-session-id");
      if (req.method === "DELETE") {
        seen.push({ method: "DELETE", sessionId, auth });
        return new Response(null, { status: 204 });
      }
      const msg = (await req.json()) as { id?: number; method: string; params?: Record<string, unknown> };
      seen.push({ method: "POST", sessionId, auth, rpcMethod: msg.method });
      if (msg.id === undefined) {
        return new Response(null, { status: 202 });
      }
      let result: unknown;
      if (msg.method === "initialize") {
        result = { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "tiny-http", version: "0.2.0" } };
      } else if (msg.method === "tools/list") {
        result = { tools: [{ name: "query_metrics", description: "Read metrics", annotations: { readOnlyHint: true } }] };
      } else if (msg.method === "tools/call") {
        result = { content: [{ type: "text", text: `called:${String(msg.params?.name)}` }], structuredContent: msg.params?.arguments ?? {} };
      } else {
        return Response.json({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Unknown method" } });
      }
      const headers: Record<string, string> = { "mcp-session-id": "sess-42" };
      if (mode === "sse") {
        const sse = [
          `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: { progress: 1 } })}\n\n`,
          `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result })}\n\n`,
        ].join("");
        return new Response(sse, { headers: { ...headers, "content-type": "text/event-stream" } });
      }
      return Response.json({ jsonrpc: "2.0", id: msg.id, result }, { headers });
    },
  });
  servers.push(server);
  return { url: `http://127.0.0.1:${server.port}/mcp`, seen };
}

describe("mcp driver (stdio)", () => {
  test("tests, inspects tools/resources, pulls resources & read-only tools, and blocks mutating tools in pull", async () => {
    const c = stdioConn();
    const ctx = { cwd: tmpdir(), env: process.env };

    const tested = await runDriver(c, "test", {}, ctx);
    expect(tested).toEqual({
      ok: true,
      data: {
        protocolVersion: "2025-03-26",
        serverInfo: { name: "tiny-stdio", version: "0.1.0" },
        capabilities: { tools: {}, resources: {} },
      },
    });

    const inspected = await runDriver(c, "inspect", {}, ctx);
    expect(inspected.ok).toBe(true);
    const inspectData = (inspected as { ok: true; data: { tools: unknown[]; resources: unknown[] } }).data;
    expect(inspectData.tools).toHaveLength(3);
    expect(inspectData.resources).toHaveLength(1);

    const singleTool = await runDriver(c, "inspect", { target: "echo" }, ctx);
    expect(singleTool.ok).toBe(true);
    expect((singleTool as { ok: true; data: { name: string } }).data.name).toBe("echo");

    const readRes = await runDriver(c, "pull", { resource: "file:///readme.md" }, ctx);
    expect(readRes).toEqual({ ok: true, data: { contents: [{ uri: "file:///readme.md", text: "# Hello from MCP" }] } });

    const callReadOnly = await runDriver(c, "pull", { resource: "echo", query: '{"msg":"hi"}' }, ctx);
    expect(callReadOnly).toEqual({
      ok: true,
      data: { content: [{ type: "text", text: JSON.stringify({ tool: "echo", args: { msg: "hi" } }) }] },
    });

    const blockedMutating = await runDriver(c, "pull", { resource: "delete_item", query: '{"id":1}' }, ctx);
    expect(blockedMutating.ok).toBe(false);
    expect((blockedMutating as { ok: false; error: string }).error).toContain("platform_push");

    // A tool outside config.read_tools goes through push, whatever its annotations.
    const blockedUnlisted = await runDriver(c, "pull", { resource: "boom" }, ctx);
    expect(blockedUnlisted.ok).toBe(false);
    expect((blockedUnlisted as { ok: false; error: string }).error).toContain("config.read_tools");
  });

  test("pushes mutating tools through the policy gate and surfaces tool isError", async () => {
    const ctx = { cwd: tmpdir(), env: process.env };
    const readOnly = stdioConn("read-only");
    const denied = await gatedPush(readOnly, { action: "delete_item", payload: { id: 7 }, dryRun: false }, {
      ...ctx,
      sessionID: "ses_mcp",
      confirm: async () => true,
    });
    expect(denied.type).toBe("denied");

    const confirmConn = stdioConn("confirm-writes");
    let sawTitle = "";
    const approved = await gatedPush(confirmConn, { action: "delete_item", payload: { id: 7 }, dryRun: false }, {
      ...ctx,
      sessionID: "ses_mcp",
      confirm: async (prompt) => {
        sawTitle = prompt.title;
        return true;
      },
    });
    expect(sawTitle).toContain("mcp-local");
    expect(approved).toEqual({
      type: "done",
      result: { ok: true, data: { content: [{ type: "text", text: JSON.stringify({ tool: "delete_item", args: { id: 7 } }) }] } },
    });

    const errored = await runDriver(confirmConn, "push", { action: "boom", payload: {} }, ctx);
    expect(errored).toEqual({ ok: false, error: "kaboom" });
  });

  test("reports stderr when a stdio MCP server exits prematurely", async () => {
    const broken: Connection = {
      id: "mcp-broken",
      platform: "mcp",
      env: "dev",
      policy: "read-only",
      config: { command: process.execPath, args: ["-e", "console.error('fatal boot error'); process.exit(2);"] },
    };
    const res = await runDriver(broken, "test", {}, { cwd: tmpdir(), env: process.env });
    expect(res.ok).toBe(false);
    expect((res as { ok: false; error: string }).error).toContain("fatal boot error");
  });
});

describe("mcp driver (streamable HTTP)", () => {
  test("handles JSON responses, Mcp-Session-Id, Bearer auth, and DELETE on close", async () => {
    const srv = startFakeHttpMcp("json");
    const c: Connection = {
      id: "mcp-http",
      platform: "mcp",
      env: "prod",
      policy: "full",
      config: { url: srv.url, token: "tok-123", read_tools: ["query_metrics"] },
    };
    const res = await runDriver(c, "pull", { resource: "query_metrics", query: '{"metric":"cpu"}' }, { cwd: tmpdir(), env: {} });
    expect(res).toEqual({ ok: true, data: { content: [{ type: "text", text: "called:query_metrics" }], structuredContent: { metric: "cpu" } } });
    expect(srv.seen[0]?.auth).toBe("Bearer tok-123");
    // After initialize, subsequent requests carry the session ID and close sends DELETE.
    expect(srv.seen.some((req) => req.rpcMethod === "tools/call" && req.sessionId === "sess-42")).toBe(true);
    expect(srv.seen.at(-1)).toEqual({ method: "DELETE", sessionId: "sess-42", auth: "Bearer tok-123" });
  });

  test("handles SSE (text/event-stream) responses with interleaved notifications", async () => {
    const srv = startFakeHttpMcp("sse");
    const c: Connection = {
      id: "mcp-sse",
      platform: "mcp",
      env: "dev",
      policy: "full",
      config: { url: srv.url },
    };
    const res = await runDriver(c, "push", { action: "query_metrics", payload: { range: "1h" } }, { cwd: tmpdir(), env: {} });
    expect(res).toEqual({ ok: true, data: { content: [{ type: "text", text: "called:query_metrics" }], structuredContent: { range: "1h" } } });
  });
});
