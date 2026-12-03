import type { EventBus } from "../events";
import { FileWatcher, findFiles, listDirectory, readFileBytes } from "../local/fs";
import { requestDirectory, resolveRealDirectory } from "../local/git";
import {
  PersistentPtyManager,
  type PersistentPtyCreateInput,
  type PersistentPtyUpdateInput,
  type PtySocketData,
} from "../local/pty";
import {
  ProjectRegistry,
  type PiHistoryFolder,
  type ProjectPatch,
  type WorktreeCreateInput,
  type WorktreeRemoveInput,
} from "../local/projects";
import { detectAvailableShells, ShellPreference } from "../local/shell";
import {
  getVcsBase,
  getVcsBranches,
  getVcsDiff,
  getVcsInfo,
  getVcsStatus,
  initVcs,
  type VcsDiffMode,
  type VcsUntrackedMode,
} from "../local/vcs";
import type { paths } from "../opencode-api";

export interface Route {
  method: string;
  pattern: URLPattern;
  handle: (request: Request, server: Bun.Server<PtySocketData>) => Response | Promise<Response>;
}

type Json200<P extends keyof paths, M extends keyof paths[P]> = paths[P][M] extends {
  responses: { 200: { content: { "application/json": infer T } } };
}
  ? T
  : never;

const TICKET_SOCKET_PATTERN = new URLPattern({ pathname: "/api/experimental/persistent-pty/:ptyID/connect" });

/** Create the bridge-local workspace services, HTTP routes, and terminal WebSocket handler. */
export function createWorkspace(events: EventBus, stateDirectory?: string, piHistory?: () => Promise<readonly PiHistoryFolder[]>) {
  const projects = new ProjectRegistry(events, { stateDirectory });
  const watcher = new FileWatcher(events);
  const shell = new ShellPreference(stateDirectory);
  const ptys = new PersistentPtyManager(events, shell);

  const projectPattern = new URLPattern({ pathname: "/api/project/:projectID" });
  const fsReadPattern = new URLPattern({ pathname: "/api/fs/read/*" });
  const sessionTerminalPattern = new URLPattern({ pathname: "/api/experimental/session/:sessionID/terminal" });
  const ptyPattern = new URLPattern({ pathname: "/api/experimental/persistent-pty/:ptyID" });
  const ptySnapshotPattern = new URLPattern({ pathname: "/api/experimental/persistent-pty/:ptyID/snapshot" });
  const ptyTokenPattern = new URLPattern({ pathname: "/api/experimental/persistent-pty/:ptyID/connect-token" });

  const routes: Route[] = [
    // Location & Project
    {
      method: "GET",
      pattern: new URLPattern({ pathname: "/api/location" }),
      handle: async (request) => {
        const dir = requestDirectory(new URL(request.url));
        const body = (await projects.resolveLocation(dir)) satisfies Json200<"/api/location", "get">;
        return Response.json(body);
      },
    },
    {
      method: "GET",
      pattern: new URLPattern({ pathname: "/api/project" }),
      handle: async (request) => {
        const archived = new URL(request.url).searchParams.get("archived") === "true";
        if (piHistory) await projects.importPiHistory(await piHistory());
        const body = projects.listProjects(archived) satisfies Json200<"/api/project", "get">;
        return Response.json(body);
      },
    },
    {
      method: "PATCH",
      pattern: projectPattern,
      handle: async (request) => {
        const projectID = param(projectPattern, request.url, "projectID");
        if (!projectID) return jsonError(400, "Missing projectID");
        const patch = await readJsonBody<ProjectPatch>(request);
        if (!patch) return jsonError(400, "Invalid JSON body");
        const updated = projects.updateProject(projectID, patch);
        if (!updated) return jsonError(404, "Project not found");
        return Response.json(updated satisfies Json200<"/api/project/{projectID}", "patch">);
      },
    },

    // Worktrees
    {
      method: "GET",
      pattern: new URLPattern({ pathname: "/api/worktree" }),
      handle: async (request) => {
        const projectID = new URL(request.url).searchParams.get("projectID");
        if (!projectID) return jsonError(400, "Missing projectID");
        const body = (await projects.listWorktrees(projectID)) satisfies Json200<"/api/worktree", "get">;
        return Response.json(body);
      },
    },
    {
      method: "POST",
      pattern: new URLPattern({ pathname: "/api/worktree" }),
      handle: async (request) => {
        const input = await readJsonBody<WorktreeCreateInput>(request);
        if (!input?.projectID) return jsonError(400, "Missing projectID");
        const result = await projects.createWorktree(input);
        if (!result.ok) return jsonError(result.status, result.message);
        return Response.json({ directory: result.directory } satisfies Json200<"/api/worktree", "post">);
      },
    },
    {
      method: "DELETE",
      pattern: new URLPattern({ pathname: "/api/worktree" }),
      handle: async (request) => {
        const input = await readJsonBody<WorktreeRemoveInput>(request);
        if (!input?.projectID || !input.directory) return jsonError(400, "Missing projectID or directory");
        const result = await projects.removeWorktree({
          projectID: input.projectID,
          directory: input.directory,
          force: Boolean(input.force),
        });
        if (!result.ok) return jsonError(result.status, result.message);
        return new Response(null, { status: 204 });
      },
    },
    {
      method: "POST",
      pattern: new URLPattern({ pathname: "/api/worktree/refresh" }),
      handle: async (request) => {
        const body = await readJsonBody<{ projectID?: string }>(request);
        if (!body?.projectID) return jsonError(400, "Missing projectID");
        const ok = await projects.refreshWorktrees(body.projectID);
        if (!ok) return jsonError(404, "Project not found");
        return new Response(null, { status: 204 });
      },
    },

    // Filesystem
    {
      method: "GET",
      pattern: new URLPattern({ pathname: "/api/fs/list" }),
      handle: async (request) => {
        const url = new URL(request.url);
        const dir = requestDirectory(url);
        const subPath = url.searchParams.get("path") ?? undefined;
        const result = await listDirectory(dir, subPath);
        if (!result.ok) return fsError(result.reason);
        const body = {
          location: { directory: result.realRoot },
          data: result.entries,
        } satisfies Json200<"/api/fs/list", "get">;
        return Response.json(body);
      },
    },
    {
      method: "GET",
      pattern: fsReadPattern,
      handle: async (request) => {
        const url = new URL(request.url);
        const dir = requestDirectory(url);
        const prefix = "/api/fs/read/";
        const rawSubPath = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : "";
        const result = await readFileBytes(dir, rawSubPath);
        if (!result.ok) return fsError(result.reason);
        return new Response(result.bytes, {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        });
      },
    },
    {
      method: "GET",
      pattern: new URLPattern({ pathname: "/api/fs/find" }),
      handle: async (request) => {
        const url = new URL(request.url);
        const dir = requestDirectory(url);
        const query = url.searchParams.get("query");
        if (query === null) return jsonError(400, "Missing query");
        const typeParam = url.searchParams.get("type");
        const type = typeParam === "file" || typeParam === "directory" ? typeParam : undefined;
        const limitRaw = url.searchParams.get("limit");
        const limit = limitRaw ? Number(limitRaw) : undefined;
        const result = await findFiles(dir, {
          query,
          type,
          limit: Number.isFinite(limit) ? limit : undefined,
        });
        if (!result.ok) return fsError(result.reason);
        const body = {
          location: { directory: result.realRoot },
          data: result.entries,
        } satisfies Json200<"/api/fs/find", "get">;
        return Response.json(body);
      },
    },
    {
      method: "POST",
      pattern: new URLPattern({ pathname: "/api/experimental/fs/watch" }),
      handle: async (request) => {
        const dir = requestDirectory(new URL(request.url));
        const body = await readJsonBody<{ path?: string }>(request);
        if (!body?.path) return jsonError(400, "Missing path");
        const status = await watcher.watch(dir, body.path);
        if (status === "outside") return jsonError(403, "Path is outside the workspace directory");
        return new Response(null, { status: 204 });
      },
    },
    {
      method: "DELETE",
      pattern: new URLPattern({ pathname: "/api/experimental/fs/watch" }),
      handle: async (request) => {
        const dir = requestDirectory(new URL(request.url));
        const body = await readJsonBody<{ path?: string }>(request);
        if (body?.path) await watcher.unwatch(dir, body.path);
        return new Response(null, { status: 204 });
      },
    },

    // VCS
    {
      method: "GET",
      pattern: new URLPattern({ pathname: "/api/vcs" }),
      handle: async (request) => {
        const dir = await resolveRealDirectory(requestDirectory(new URL(request.url)));
        const data = await getVcsInfo(dir);
        return Response.json({ location: { directory: dir }, data } satisfies Json200<"/api/vcs", "get">);
      },
    },
    {
      method: "GET",
      pattern: new URLPattern({ pathname: "/api/vcs/status" }),
      handle: async (request) => {
        const dir = await resolveRealDirectory(requestDirectory(new URL(request.url)));
        const data = await getVcsStatus(dir);
        return Response.json({ location: { directory: dir }, data } satisfies Json200<"/api/vcs/status", "get">);
      },
    },
    {
      method: "GET",
      pattern: new URLPattern({ pathname: "/api/vcs/branch" }),
      handle: async (request) => {
        const url = new URL(request.url);
        const dir = await resolveRealDirectory(requestDirectory(url));
        const search = url.searchParams.get("search") ?? undefined;
        const limitRaw = url.searchParams.get("limit");
        const limit = limitRaw ? Number(limitRaw) : undefined;
        const data = await getVcsBranches(dir, search, Number.isFinite(limit) ? limit : 50);
        return Response.json({ location: { directory: dir }, data } satisfies Json200<"/api/vcs/branch", "get">);
      },
    },
    {
      method: "GET",
      pattern: new URLPattern({ pathname: "/api/vcs/diff" }),
      handle: async (request) => {
        const url = new URL(request.url);
        const dir = await resolveRealDirectory(requestDirectory(url));
        const modeRaw = url.searchParams.get("mode") ?? "working";
        if (modeRaw !== "working" && modeRaw !== "branch" && modeRaw !== "committed") {
          return jsonError(400, "Invalid diff mode");
        }
        const mode: VcsDiffMode = modeRaw;
        const base = url.searchParams.get("base") ?? undefined;
        const contextRaw = url.searchParams.get("context");
        const context = contextRaw !== null ? Number(contextRaw) : undefined;
        const untrackedRaw = url.searchParams.get("untracked");
        const untracked: VcsUntrackedMode | undefined = untrackedRaw === "files" || untrackedRaw === "folders"
          ? untrackedRaw
          : undefined;
        const data = await getVcsDiff(dir, {
          mode,
          base,
          context: Number.isFinite(context) ? context : undefined,
          untracked,
        });
        return Response.json({ location: { directory: dir }, data } satisfies Json200<"/api/vcs/diff", "get">);
      },
    },
    {
      method: "GET",
      pattern: new URLPattern({ pathname: "/api/vcs/base" }),
      handle: async (request) => {
        const dir = await resolveRealDirectory(requestDirectory(new URL(request.url)));
        const data = await getVcsBase(dir);
        return Response.json({ location: { directory: dir }, data } satisfies Json200<"/api/vcs/base", "get">);
      },
    },
    {
      method: "POST",
      pattern: new URLPattern({ pathname: "/api/vcs/init" }),
      handle: async (request) => {
        const dir = await resolveRealDirectory(requestDirectory(new URL(request.url)));
        const ok = await initVcs(dir);
        return ok ? new Response(null, { status: 204 }) : jsonError(400, "Failed to initialize git repository");
      },
    },

    // Shell & Shell Config
    {
      method: "GET",
      pattern: new URLPattern({ pathname: "/api/shell" }),
      handle: async (request) => {
        const dir = await resolveRealDirectory(requestDirectory(new URL(request.url)));
        return Response.json({ location: { directory: dir }, data: [] } satisfies Json200<"/api/shell", "get">);
      },
    },
    {
      method: "GET",
      pattern: new URLPattern({ pathname: "/api/config/shell" }),
      handle: async () => {
        const shells = await detectAvailableShells();
        return Response.json(shells satisfies Json200<"/api/config/shell", "get">);
      },
    },
    // Pi keeps its own config; the only OpenCode setting served is the terminal shell from Settings.
    {
      method: "GET",
      pattern: new URLPattern({ pathname: "/api/config" }),
      handle: () => {
        const picked = shell.get();
        const body = (picked ? [{ type: "document", info: { shell: picked } }] : []) satisfies Json200<"/api/config", "get">;
        return Response.json(body);
      },
    },
    {
      method: "PATCH",
      pattern: new URLPattern({ pathname: "/api/experimental/config" }),
      handle: async (request) => {
        const patch = await readJsonBody<{ shell?: unknown }>(request);
        if (!patch || (patch.shell !== null && typeof patch.shell !== "string")) return jsonError(400, "Expected { shell: string | null }");
        shell.set(patch.shell);
        events.publish("config.updated", {});
        return new Response(null, { status: 204 });
      },
    },

    // Persistent PTY
    {
      method: "GET",
      pattern: sessionTerminalPattern,
      handle: (request) => {
        const sessionID = param(sessionTerminalPattern, request.url, "sessionID");
        if (!sessionID) return jsonError(400, "Missing sessionID");
        const body = { data: ptys.listForSession(sessionID) } satisfies Json200<
          "/api/experimental/session/{sessionID}/terminal",
          "get"
        >;
        return Response.json(body);
      },
    },
    {
      method: "POST",
      pattern: sessionTerminalPattern,
      handle: async (request) => {
        const sessionID = param(sessionTerminalPattern, request.url, "sessionID");
        if (!sessionID) return jsonError(400, "Missing sessionID");
        const input = await readJsonBody<PersistentPtyCreateInput>(request);
        if (!input) return jsonError(400, "Invalid JSON body");
        const info = await ptys.create(sessionID, {
          command: input.command,
          args: Array.isArray(input.args) ? input.args : [],
          cwd: input.cwd,
          title: input.title ?? "Terminal",
          env: input.env ?? {},
          size: input.size,
        });
        const body = { data: info } satisfies Json200<"/api/experimental/session/{sessionID}/terminal", "post">;
        return Response.json(body);
      },
    },
    {
      method: "GET",
      pattern: ptyPattern,
      handle: (request) => {
        const ptyID = param(ptyPattern, request.url, "ptyID");
        if (!ptyID) return jsonError(400, "Missing ptyID");
        const info = ptys.get(ptyID);
        if (!info) return jsonError(404, "Terminal not found");
        return Response.json({ data: info } satisfies Json200<"/api/experimental/persistent-pty/{ptyID}", "get">);
      },
    },
    {
      method: "PUT",
      pattern: ptyPattern,
      handle: async (request) => {
        const ptyID = param(ptyPattern, request.url, "ptyID");
        if (!ptyID) return jsonError(400, "Missing ptyID");
        const input = await readJsonBody<PersistentPtyUpdateInput>(request);
        if (!input) return jsonError(400, "Invalid JSON body");
        const info = ptys.update(ptyID, input);
        if (!info) return jsonError(404, "Terminal not found");
        return Response.json({ data: info } satisfies Json200<"/api/experimental/persistent-pty/{ptyID}", "put">);
      },
    },
    {
      method: "DELETE",
      pattern: ptyPattern,
      handle: (request) => {
        const ptyID = param(ptyPattern, request.url, "ptyID");
        if (!ptyID) return jsonError(400, "Missing ptyID");
        return ptys.remove(ptyID) ? new Response(null, { status: 204 }) : jsonError(404, "Terminal not found");
      },
    },
    {
      method: "GET",
      pattern: ptySnapshotPattern,
      handle: (request) => {
        const ptyID = param(ptySnapshotPattern, request.url, "ptyID");
        if (!ptyID) return jsonError(400, "Missing ptyID");
        const snap = ptys.snapshot(ptyID);
        if (!snap) return jsonError(404, "Terminal not found");
        return Response.json({ data: snap } satisfies Json200<"/api/experimental/persistent-pty/{ptyID}/snapshot", "get">);
      },
    },
    {
      method: "POST",
      pattern: ptyTokenPattern,
      handle: (request) => {
        const ptyID = param(ptyTokenPattern, request.url, "ptyID");
        if (!ptyID) return jsonError(400, "Missing ptyID");
        const token = ptys.createConnectToken(ptyID);
        if (!token) return jsonError(404, "Terminal not found");
        return Response.json({ data: token } satisfies Json200<
          "/api/experimental/persistent-pty/{ptyID}/connect-token",
          "post"
        >);
      },
    },
  ];

  function isTicketSocket(method: string, url: URL): boolean {
    return method === "GET" && TICKET_SOCKET_PATTERN.test(url);
  }

  function handleTicketSocket(request: Request, server: Bun.Server<PtySocketData>): Response | undefined {
    const url = new URL(request.url);
    const ptyID = param(TICKET_SOCKET_PATTERN, request.url, "ptyID");
    if (!ptyID) return jsonError(400, "Missing ptyID");
    if (!ptys.get(ptyID)) return jsonError(404, "Terminal not found");
    if (!ptys.consumeTicket(ptyID, url.searchParams.get("ticket"))) {
      return Response.json({ _tag: "UnauthorizedError", message: "Invalid terminal ticket" }, { status: 401 });
    }
    const cursorRaw = Number(url.searchParams.get("cursor") ?? "0");
    const upgraded = server.upgrade(request, {
      data: {
        ptyID,
        attachmentID: url.searchParams.get("attachment_id") || `client-${Date.now()}`,
        cursor: Number.isFinite(cursorRaw) && cursorRaw >= 0 ? cursorRaw : 0,
        observer: url.searchParams.get("role") === "observer",
        takeover: url.searchParams.get("takeover") === "true",
      },
    });
    return upgraded ? undefined : jsonError(400, "WebSocket upgrade required");
  }

  async function close(): Promise<void> {
    watcher.closeAll();
    await ptys.closeAll();
    projects.close();
  }

  return { routes, websocket: ptys.websocket, isTicketSocket, handleTicketSocket, close, resolveLocation: (directory: string, activeAt?: number) => projects.resolveLocation(directory, activeAt) };
}

function param(pattern: URLPattern, url: string, name: string): string | undefined {
  const value = pattern.exec(url)?.pathname.groups[name];
  if (!value) return undefined;
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

async function readJsonBody<T>(request: Request): Promise<T | undefined> {
  try {
    const text = await request.text();
    if (!text.trim()) return {} as T;
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}

function fsError(reason: "outside" | "not-found" | "not-file" | "not-dir" | "bad-path"): Response {
  if (reason === "outside") return jsonError(403, "Path is outside the workspace directory");
  if (reason === "not-found") return jsonError(404, "Path not found");
  return jsonError(400, `Invalid path (${reason})`);
}

function jsonError(status: number, message: string): Response {
  return Response.json({ message }, { status });
}
