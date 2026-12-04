// The Pi extension's side of the connection registry (`extension.ts`), as `browser/routes.ts`
// serves the browser tools: a Pi the bridge spawned proves its session with a token the bridge
// derived for that session, so the bridge's own Basic auth does not apply under `/pi-rune/connections/`.
//
// A push that needs the person's approval answers `{ type: "confirm", id, title, message }`; the
// extension asks with `ctx.ui.confirm` and posts the answer to `confirm`, which answers with the
// push's outcome. What runs is the request the person saw: the extension sends only the answer.

import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { Route } from "../routes/workspace";
import { CATALOG, summarize } from "./catalog";
import { gatedPush, type ConfirmPrompt, type PushOutcome } from "./policy";
import { runDriver } from "./runner";
import { loadConnections } from "./store";
import type { Catalog } from "./types";

const AGENT_PREFIX = "/pi-rune/connections/";
/** How long a push waits for the person's answer before it counts as declined. */
const CONFIRM_TIMEOUT_MS = 10 * 60_000;

export type PushReply = PushOutcome | ({ type: "confirm"; id: string } & ConfirmPrompt);

type Pending = { sessionID: string; answer: (approved: boolean) => void; outcome: Promise<PushOutcome> };
type Body = Record<string, unknown> & { cwd: string; connection?: unknown };

export function createConnections(stateDirectory?: string, catalog: Catalog = CATALOG) {
  const secret = randomBytes(32);
  const token = (sessionID: string) => createHmac("sha256", secret).update(sessionID).digest("hex");
  const pending = new Map<string, Pending>();
  const shutdown = new AbortController();

  function agentSession(request: Request): string | undefined {
    const sessionID = request.headers.get("x-pi-rune-session") ?? "";
    const provided = request.headers.get("authorization")?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
    if (!sessionID || !provided) return undefined;
    return timingSafeEqual(Buffer.from(provided), Buffer.from(token(sessionID))) ? sessionID : undefined;
  }

  function agentRoute(path: string, handle: (body: Body, sessionID: string, request: Request) => unknown): Route {
    return {
      method: "POST",
      pattern: new URLPattern({ pathname: AGENT_PREFIX + path }),
      async handle(request, server) {
        const sessionID = agentSession(request);
        if (!sessionID) return Response.json({ message: "Invalid connections token" }, { status: 401 });
        const body = await request.json().catch(() => undefined) as Body | undefined;
        if (typeof body?.cwd !== "string") return Response.json({ message: "Expected { cwd, … }" }, { status: 400 });
        // A driver or the person's answer may take minutes.
        server.timeout(request, 0);
        return Response.json(await handle(body, sessionID, request));
      },
    };
  }

  function find(body: Body) {
    const loaded = loadConnections(body.cwd, stateDirectory);
    if (loaded.errors.length) throw new Error(`Connections configuration is invalid: ${loaded.errors.join("; ")}`);
    const connection = loaded.connections.find((entry) => entry.id === body.connection);
    if (connection) return connection;
    const known = loaded.connections.map((entry) => entry.id).join(", ") || "none";
    throw new Error(`No connection ${JSON.stringify(body.connection)} (configured: ${known}).`);
  }

  // Approval arrives in a second request, so the gate uses the server lifetime, not the first request's.
  async function push(body: Body, sessionID: string): Promise<PushReply> {
    if (typeof body.action !== "string" || !body.action.trim() || (body.dry_run !== undefined && typeof body.dry_run !== "boolean")) {
      return { type: "denied", reason: "Expected a nonempty action and an optional boolean dry_run." };
    }
    const input = { action: body.action, payload: body.payload, dryRun: body.dry_run === true };
    const connection = find(body);
    const asked = Promise.withResolvers<PushReply>();
    const outcome = Promise.resolve().then(() => gatedPush(connection, input, {
      cwd: body.cwd, env: process.env, stateDirectory, catalog, sessionID, signal: shutdown.signal,
      confirm: (prompt: ConfirmPrompt) => {
        if (shutdown.signal.aborted) return Promise.resolve(false);
        const id = randomUUID();
        const { promise, resolve } = Promise.withResolvers<boolean>();
        const answer = (approved: boolean) => {
          clearTimeout(timer);
          pending.delete(id);
          resolve(approved);
        };
        const timer = setTimeout(() => answer(false), CONFIRM_TIMEOUT_MS);
        pending.set(id, { sessionID, answer, outcome });
        asked.resolve({ type: "confirm", id, ...prompt });
        return promise;
      },
    }));
    return Promise.race([outcome, asked.promise]);
  }

  const routes: Route[] = [
    agentRoute("list", (body) => {
      const { connections, errors } = loadConnections(body.cwd, stateDirectory);
      return { connections: connections.map((connection) => summarize(connection, catalog)), errors };
    }),
    agentRoute("run", async (body, _, request) => {
      const op = body.op;
      if (op !== "inspect" && op !== "pull" && op !== "test") return { ok: false, error: "op must be inspect, pull or test" };
      try {
        const args = isObject(body.args) ? body.args : {};
        return await runDriver(find(body), op, args, { cwd: body.cwd, env: process.env, signal: request.signal, stateDirectory, catalog });
      } catch (error) {
        return { ok: false, error: (error as Error).message };
      }
    }),
    agentRoute("push", async (body, sessionID): Promise<PushReply> => {
      try {
        return await push(body, sessionID);
      } catch (error) {
        return { type: "denied", reason: (error as Error).message };
      }
    }),
    agentRoute("confirm", async (body, sessionID): Promise<PushReply> => {
      const entry = typeof body.id === "string" ? pending.get(body.id) : undefined;
      if (!entry || entry.sessionID !== sessionID) return { type: "denied", reason: "This approval request is no longer pending." };
      entry.answer(body.approved === true);
      return entry.outcome;
    }),
  ];

  return {
    routes,
    /** Whether a request is the Pi extension's, which carries a session token instead of the bridge's password. */
    isAgentRequest: (url: URL) => url.pathname.startsWith(AGENT_PREFIX),
    /** The variables a spawned Pi needs to use `sessionID`'s connections. */
    agentEnv: (sessionID: string) => ({ PI_RUNE_CONNECTIONS_TOKEN: token(sessionID) }),
    close: () => {
      shutdown.abort();
      for (const entry of pending.values()) entry.answer(false);
    },
  };
}

function isObject(input: unknown): input is Record<string, unknown> {
  return input !== null && typeof input === "object" && !Array.isArray(input);
}
