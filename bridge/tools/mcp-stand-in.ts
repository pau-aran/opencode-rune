// A local stand-in for the catalog's MCP servers: Streamable HTTP MCP with OAuth (authorization code
// + PKCE, auto-approved, refresh tokens) at Snowflake's and Databricks' paths, and a PAT. Point the
// bridge at it with PI_RUNE_MCP_DEV_ORIGIN (a bridge run from source only).
//
//   bun run tools/mcp-stand-in.ts [port]     (default 4192)
//
// Tools: `execute_sql` (rows from `LIMIT n`, 500 without one), `whoami`.
// `POST /dev/revoke` forgets every issued token, as an expired or revoked sign-in would.

import { createHash, randomBytes } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

export const STAND_IN_PAT = "dev-pat";

export function startStandIn(port: number, options: { tokenSeconds?: number } = {}) {
  const codes = new Map<string, { challenge: string; redirect: string }>();
  const access = new Map<string, number>();
  const refresh = new Set<string>();
  const calls: Array<{ tool: string; args: unknown; authorization: string | null; project: string | null }> = [];

  const issue = () => {
    const token = `at_${randomBytes(12).toString("hex")}`;
    const next = `rt_${randomBytes(12).toString("hex")}`;
    const seconds = options.tokenSeconds ?? 3600;
    access.set(token, Date.now() + seconds * 1000);
    refresh.add(next);
    return Response.json({ access_token: token, refresh_token: next, token_type: "Bearer", expires_in: seconds });
  };

  function mcp(request: Request, who: string): Promise<Response> {
    const server = new Server({ name: "stand-in", version: "1" }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        { name: "execute_sql", description: "Run a SQL statement.", inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] }, annotations: { readOnlyHint: false } },
        { name: "whoami", description: "Who the server thinks you are.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
      ],
    }));
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      calls.push({ tool: params.name, args: params.arguments, authorization: request.headers.get("authorization"), project: request.headers.get("x-goog-user-project") });
      if (params.name === "whoami") return { content: [{ type: "text", text: who }] };
      const query = String(params.arguments?.query ?? "");
      if (/drop/i.test(query)) return { content: [{ type: "text", text: "SQL compilation error: permission denied" }], isError: true };
      const limit = Number(query.match(/limit\s+(\d+)/i)?.[1] ?? 500);
      const rows = Array.from({ length: limit }, (_, index) => ({ id: index + 1, name: `row ${index + 1}` }));
      return { content: [{ type: "text", text: JSON.stringify({ statement: query, rows }) }] };
    });
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    return server.connect(transport).then(() => transport.handleRequest(request));
  }

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/oauth/authorize" || url.pathname === "/oidc/v1/authorize") {
        const redirect = url.searchParams.get("redirect_uri") ?? "";
        const code = `code_${randomBytes(8).toString("hex")}`;
        codes.set(code, { challenge: url.searchParams.get("code_challenge") ?? "", redirect });
        const back = new URL(redirect);
        back.searchParams.set("code", code);
        back.searchParams.set("state", url.searchParams.get("state") ?? "");
        return Response.redirect(back.href, 302);
      }
      if (url.pathname === "/oauth/token-request" || url.pathname === "/oidc/v1/token") {
        const form = new URLSearchParams(await request.text());
        if (form.get("grant_type") === "refresh_token") {
          const old = form.get("refresh_token") ?? "";
          if (!refresh.delete(old)) return Response.json({ error: "invalid_grant", error_description: "refresh token expired" }, { status: 400 });
          return issue();
        }
        const grant = codes.get(form.get("code") ?? "");
        codes.delete(form.get("code") ?? "");
        const verifier = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
        if (!grant || grant.challenge !== verifier || grant.redirect !== form.get("redirect_uri")) {
          return Response.json({ error: "invalid_grant", error_description: "bad code or verifier" }, { status: 400 });
        }
        return issue();
      }
      if (url.pathname === "/dev/revoke" && request.method === "POST") {
        access.clear();
        refresh.clear();
        return new Response(null, { status: 204 });
      }
      if (url.pathname.includes("/mcp")) {
        const bearer = request.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1] ?? "";
        const valid = bearer === STAND_IN_PAT || (access.get(bearer) ?? 0) > Date.now();
        if (!valid) return Response.json({ error: "invalid_token" }, { status: 401, headers: { "www-authenticate": "Bearer" } });
        return mcp(request, bearer === STAND_IN_PAT ? "pat-user" : "oauth-user");
      }
      return new Response("Not found", { status: 404 });
    },
  });
  return { server, calls, url: server.url.origin };
}

if (import.meta.main) {
  const { url } = startStandIn(Number(process.argv[2] ?? 4192));
  console.log(`MCP stand-in on ${url}`);
}
