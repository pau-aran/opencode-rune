import { requestDirectory } from "../local/git";
import type { components, paths } from "../opencode-api";

export interface DeclinedRoute {
  method: "GET" | "POST";
  pattern: URLPattern;
  handle: (request: Request) => Response;
}

type Get200<P extends keyof paths> = paths[P] extends {
  get: { responses: { 200: { content: { "application/json": infer T } } } };
}
  ? T
  : never;

type Post200<P extends keyof paths> = paths[P] extends {
  post: { responses: { 200: { content: { "application/json": infer T } } } };
}
  ? T
  : never;

const RPC_PATTERN = new URLPattern({ pathname: "/api/rpc/:rpcID/:method" });

function unsupported(message: string): Response {
  const body: Pick<components["schemas"]["UnknownErrorEncoded"], "message"> = { message };
  return Response.json(body, { status: 501 });
}

function locationOf(request: Request): components["schemas"]["Location.PublicRef"] {
  return { directory: requestDirectory(new URL(request.url)) };
}

function decodeSegment(raw: string | undefined): string {
  if (!raw) return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function handleRpc(request: Request): Response {
  const groups = RPC_PATTERN.exec(request.url)?.pathname.groups;
  const rpcID = decodeSegment(groups?.rpcID);
  const method = decodeSegment(groups?.method);
  if (rpcID === "opencode.goal" && method === "get") {
    const body = { output: null } satisfies Post200<"/api/rpc/{rpcID}/{method}">;
    return Response.json(body);
  }
  const body: components["schemas"]["RpcErrorEncoded"] = {
    _tag: "RpcError",
    type: "rpc.unavailable",
    message: `RPC is unavailable: ${rpcID}`,
  };
  return Response.json(body, { status: 400 });
}

/** Deliberate empty or declined answers for OpenCode features Pi does not implement. */
export const declinedRoutes: DeclinedRoute[] = [
  {
    method: "GET",
    pattern: new URLPattern({ pathname: "/api/experimental/flag" }),
    handle: (request) => {
      const body = {
        location: locationOf(request),
        data: { full_codemode: false },
      } satisfies Get200<"/api/experimental/flag">;
      return Response.json(body);
    },
  },
  {
    method: "GET",
    pattern: new URLPattern({ pathname: "/api/experimental/client-mcp" }),
    handle: () => unsupported("Client MCP is not supported"),
  },
  {
    method: "GET",
    pattern: new URLPattern({ pathname: "/api/experimental/automation" }),
    handle: () => unsupported("Automations are not supported"),
  },
  {
    method: "GET",
    pattern: new URLPattern({ pathname: "/api/experimental/job" }),
    handle: () => unsupported("Background jobs are not supported"),
  },
  {
    method: "GET",
    pattern: new URLPattern({ pathname: "/api/experimental/usage/limits" }),
    handle: (request) => {
      const body = {
        location: locationOf(request),
        data: null,
      } satisfies Get200<"/api/experimental/usage/limits">;
      return Response.json(body);
    },
  },
  {
    method: "GET",
    pattern: new URLPattern({ pathname: "/api/integration" }),
    handle: (request) => {
      const body = {
        location: locationOf(request),
        data: [],
      } satisfies Get200<"/api/integration">;
      return Response.json(body);
    },
  },
  {
    method: "GET",
    pattern: new URLPattern({ pathname: "/api/plugin" }),
    handle: (request) => {
      const body = {
        location: locationOf(request),
        data: [],
      } satisfies Get200<"/api/plugin">;
      return Response.json(body);
    },
  },
  {
    method: "POST",
    pattern: RPC_PATTERN,
    handle: handleRpc,
  },
];
