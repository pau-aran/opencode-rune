import { isAbsolute } from "node:path";
import { requestDirectory } from "../local/git";
import type { components, paths } from "../opencode-api";
import { newBridgeMessageId, type BridgeRuntime } from "../runtime";
import type { Route } from "./workspace";

type Schemas = components["schemas"];
type Session = NonNullable<Awaited<ReturnType<BridgeRuntime["findSession"]>>>;
type SessionPath = Extract<keyof paths, `/api/session${string}`>;
type Json200<P extends SessionPath, M extends keyof paths[P]> = paths[P][M] extends {
  responses: { 200: { content: { "application/json": infer T } } };
} ? T : never;

/** Session CRUD, transcript pages and prompt/interrupt endpoints used by Rune. */
export function createSessionRoutes(runtime: BridgeRuntime): Route[] {
  const root = new URLPattern({ pathname: "/api/session" });
  const active = new URLPattern({ pathname: "/api/session/active" });

  function sessionRoute(method: string, suffix: string, handle: (session: Session, request: Request, url: URL, messageID?: string) => Response | Promise<Response>): Route {
    const pattern = new URLPattern({ pathname: `/api/session/:sessionID${suffix}` });
    return { method, pattern, async handle(request) {
      const url = new URL(request.url);
      const params = pattern.exec(url)?.pathname.groups;
      const id = params?.sessionID ?? "";
      try {
        const session = await runtime.findSession(id, url.searchParams.get("location[directory]") ?? undefined);
        if (session) return await handle(session, request, url, params?.messageID);
        return Response.json({ _tag: "SessionNotFoundError", sessionID: id, message: "Pi session not found" } satisfies Schemas["SessionNotFoundErrorEncoded"], { status: 404 });
      } catch (error) {
        console.error(`Pi session route failed: ${method} ${suffix || "/"}`, error instanceof Error ? error.name : "unknown error");
        return Response.json({ _tag: "ServiceUnavailableError", message: "Pi session is unavailable" } satisfies Schemas["ServiceUnavailableErrorEncoded"], { status: 503 });
      }
    } };
  }

  return [
    { method: "GET", pattern: active, handle: () => Response.json({ data: runtime.activeSessions() } satisfies Json200<"/api/session/active", "get">) },
    { method: "GET", pattern: root, async handle(request) {
      const query = new URL(request.url).searchParams;
      const directory = query.get("location[directory]") ?? undefined;
      const parentID = query.get("parentID");
      const projectID = query.get("projectID");
      const sessions = (await runtime.listSessions(directory)).filter(info => (parentID === null || parentID === info.parentID) && (projectID === null || projectID === info.projectID));
      sessions.sort((a, b) => a.time.updated - b.time.updated || a.id.localeCompare(b.id));
      return Response.json(sessionPage(sessions, query, "desc") satisfies Json200<"/api/session", "get">);
    } },
    { method: "POST", pattern: root, async handle(request) {
      const raw: unknown = await request.json().catch(() => undefined);
      if (!isObject(raw)) return invalidSessionRequest("Expected a session location");
      if (raw.parentID != null) return unsupportedSessionRequest("Pi does not create child sessions");
      const directory = isObject(raw.location) ? raw.location.directory : requestDirectory(new URL(request.url));
      if (typeof directory !== "string" || !isAbsolute(directory)) return invalidSessionRequest("Session directory must be absolute");
      const title = typeof raw.title === "string" ? raw.title.trim() || undefined : undefined;
      return Response.json({ data: await runtime.createSession(directory, title) } satisfies Json200<"/api/session", "post">);
    } },
    sessionRoute("GET", "", async session => Response.json({ data: await runtime.sessionDetails(session) } satisfies Json200<"/api/session/{sessionID}", "get">)),
    sessionRoute("GET", "/message", async (session, _, url) => Response.json(
      sessionPage(await runtime.sessionMessages(session), url.searchParams, "asc") satisfies Json200<"/api/session/{sessionID}/message", "get">,
    )),
    sessionRoute("GET", "/message/:messageID", async (session, _, _url, messageID) => {
      const data = (await runtime.sessionMessages(session)).find(message => message.id === messageID);
      if (data) return Response.json({ data } satisfies Json200<"/api/session/{sessionID}/message/{messageID}", "get">);
      return Response.json({ _tag: "MessageNotFoundError", sessionID: session.info.id, messageID: messageID ?? "", message: "Pi message not found" } satisfies Schemas["MessageNotFoundErrorEncoded"], { status: 404 });
    }),
    // These are view reads even when Pi has no corresponding feature; see contract/endpoints.md.
    sessionRoute("GET", "/inbox", () => Response.json({ data: [] } satisfies Json200<"/api/session/{sessionID}/inbox", "get">)),
    sessionRoute("GET", "/form", () => Response.json({ data: [] } satisfies Json200<"/api/session/{sessionID}/form", "get">)),
    sessionRoute("GET", "/permission", () => Response.json({ data: [] } satisfies Json200<"/api/session/{sessionID}/permission", "get">)),
    sessionRoute("PATCH", "", async (session, request) => {
      const body: unknown = await request.json().catch(() => undefined);
      if (!isObject(body) || typeof body.title !== "string" || !body.title.trim()) return invalidSessionRequest("Session title must not be empty");
      await runtime.renameSession(session, body.title.trim());
      return new Response(null, { status: 204 });
    }),
    sessionRoute("DELETE", "", async session => {
      if (runtime.sessionIsActive(session.info.id)) return sessionBusy();
      await runtime.deleteSession(session);
      return new Response(null, { status: 204 });
    }),
    sessionRoute("POST", "/prompt", async (session, request) => {
      const raw: unknown = await request.json().catch(() => undefined);
      if (!isObject(raw) || typeof raw.text !== "string" || !raw.text.trim()) return invalidSessionRequest("Prompt text must not be empty");
      if ([raw.files, raw.agents, raw.skills].some(value => Array.isArray(value) && value.length)) return unsupportedSessionRequest("Only text prompts are supported");
      if (raw.resume === false || raw.delivery === "queue") return unsupportedSessionRequest("Queued prompts are not supported");
      if (raw.id != null && (typeof raw.id !== "string" || !/^msg_[A-Za-z0-9_-]+$/.test(raw.id))) return invalidSessionRequest("Invalid prompt message ID");
      const time = { created: Date.now() };
      const id = typeof raw.id === "string" ? raw.id : newBridgeMessageId(time.created);
      const metadata = isObject(raw.metadata) ? raw.metadata : undefined;
      const item: Schemas["Session.Inbox.User"] = { id, sessionID: session.info.id, time, type: "user", payload: { text: raw.text, metadata }, delivery: "steer" };
      const result = runtime.submitPrompt(session, item);
      if (result.type === "busy") return sessionBusy();
      return Response.json({ data: result.item } satisfies Json200<"/api/session/{sessionID}/prompt", "post">);
    }),
    sessionRoute("POST", "/interrupt", async session => Response.json({ interrupted: await runtime.interruptSession(session.info.id) } satisfies Json200<"/api/session/{sessionID}/interrupt", "post">)),
  ];
}

function sessionPage<T extends { id: string }>(items: T[], query: URLSearchParams, defaultOrder: "asc" | "desc") {
  if ((query.get("order") ?? defaultOrder) === "desc") items.reverse();
  const requested = Number(query.get("limit"));
  const limit = Number.isSafeInteger(requested) && requested > 0 ? Math.min(requested, 200) : 100;
  const cursor = query.get("cursor");
  const [direction, anchor] = cursor ? Buffer.from(cursor, "base64url").toString().split(":") : [];
  const at = anchor ? items.findIndex(item => item.id === anchor) : -1;
  const start = direction === "previous" && at >= 0 ? Math.max(at - limit, 0) : at + 1;
  const end = direction === "previous" && at >= 0 ? at : start + limit;
  const data = items.slice(start, end);
  return { data, cursor: {
    previous: start > 0 && data[0] ? Buffer.from(`previous:${data[0].id}`).toString("base64url") : null,
    next: end < items.length && data.at(-1) ? Buffer.from(`next:${data.at(-1)?.id}`).toString("base64url") : null,
  } };
}

function isObject(input: unknown): input is Record<string, unknown> {
  return input !== null && typeof input === "object" && !Array.isArray(input);
}

function invalidSessionRequest(message: string): Response {
  return Response.json({ _tag: "InvalidRequestError", message } satisfies Schemas["InvalidRequestErrorEncoded"], { status: 400 });
}

function unsupportedSessionRequest(message: string): Response {
  return Response.json({ message } satisfies Pick<Schemas["UnknownErrorEncoded"], "message">, { status: 501 });
}

function sessionBusy(): Response {
  return Response.json({ message: "Pi session is running" } satisfies Pick<Schemas["UnknownErrorEncoded"], "message">, { status: 409 });
}
