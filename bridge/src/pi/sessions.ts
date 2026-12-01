import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Indexed Pi session metadata; timestamps are Unix milliseconds, parentSession is a file path. */
export type PiSessionSummary = {
  readonly id: string;
  readonly cwd: string;
  readonly path: string;
  readonly createdAt: number;
  readonly lastActivityAt: number;
  readonly name?: string;
  readonly firstUserMessage?: string;
  readonly parentSession?: string;
};

/** Storage overrides corresponding to Pi's --session-dir and environment. */
export type PiSessionIndexOptions = { sessionDir?: string; env?: NodeJS.ProcessEnv };

type SessionFileCache = { mtime: bigint; size: bigint; summary: PiSessionSummary | undefined };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseObject(line: string | undefined): Record<string, unknown> | undefined {
  if (!line) return;
  try {
    const value: unknown = JSON.parse(line);
    if (isRecord(value)) return value;
  } catch { /* Pi may be appending the final entry as we read. */ }
}

function piPath(cwd: string, value: string): string {
  if (value === "~") return homedir();
  if (value.startsWith("~/") || (process.platform === "win32" && value.startsWith("~\\"))) return resolve(homedir(), value.slice(2));
  return value.startsWith("file://") ? fileURLToPath(value) : resolve(cwd, value);
}

async function readSessionDirSetting(settingsPath: string): Promise<string | undefined> {
  const text = await readFile(settingsPath, "utf8").catch(() => undefined);
  const setting = parseObject(text)?.sessionDir;
  return typeof setting === "string" && setting ? setting : undefined;
}

function parseSessionText(content: unknown): string | undefined {
  if (typeof content === "string") return content || undefined;
  if (!Array.isArray(content)) return;
  return content.flatMap((block: unknown) =>
    isRecord(block) && block.type === "text" && typeof block.text === "string" ? [block.text] : [],
  ).join(" ") || undefined;
}

function parseSessionSummary(path: string, text: string): PiSessionSummary | undefined {
  const [firstLine, ...lines] = text.split("\n");
  const header = parseObject(firstLine);
  if (header?.type !== "session" || typeof header.id !== "string" || typeof header.cwd !== "string" || typeof header.timestamp !== "string") return;
  const createdAt = Date.parse(header.timestamp);
  if (!Number.isFinite(createdAt)) return;

  const { id, cwd } = header;
  const parentSession = typeof header.parentSession === "string" ? header.parentSession : undefined;
  let name: string | undefined;
  let firstUserMessage: string | undefined;
  let latestMessageTime = 0;
  for (const line of lines) {
    const entry = parseObject(line);
    if (entry?.type === "session_info") name = typeof entry.name === "string" ? entry.name.trim() || undefined : undefined;
    if (entry?.type !== "message" || !isRecord(entry.message)) continue;
    const { message } = entry;
    if (message.role === "user") firstUserMessage ??= parseSessionText(message.content);
    if (message.role === "user" || message.role === "assistant") latestMessageTime = Math.max(latestMessageTime, messageTime(entry, message));
  }
  return { id, cwd, path, parentSession, createdAt, lastActivityAt: latestMessageTime || createdAt, name, firstUserMessage };
}

function messageTime(entry: Record<string, unknown>, message: Record<string, unknown>): number {
  if (typeof message.timestamp === "number" && Number.isFinite(message.timestamp)) return message.timestamp;
  return typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) || 0 : 0;
}

/** Index Pi session files without starting Pi; file bodies are cached by path, mtime and size. */
export class PiSessionIndex {
  #cache = new Map<string, Map<string, SessionFileCache>>();
  #env: NodeJS.ProcessEnv;

  constructor(private readonly options: PiSessionIndexOptions = {}) {
    this.#env = options.env ?? process.env;
  }

  /** Effective storage directory for Pi launched from cwd, following Pi precedence. */
  async sessionDirectory(cwd: string): Promise<string> {
    const storage = await this.#storage(resolve(cwd));
    return storage.override ?? storage.defaultBucket;
  }

  /** List newest first, scoped to cwd if given; otherwise scan Pi's global default buckets or active override. */
  async list(cwd?: string): Promise<PiSessionSummary[]> {
    const directory = resolve(cwd ?? process.cwd());
    const { override, defaultBucket, root } = await this.#storage(directory);
    if (cwd !== undefined) {
      const summaries = await this.#scan(override ?? defaultBucket);
      return summaries.filter((session) => sameCwd(session.cwd, directory)).sort(newestFirst);
    }
    if (override) return (await this.#scan(override)).sort(newestFirst);
    const summaries: PiSessionSummary[] = [];
    for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
      if (entry.isDirectory() || entry.isSymbolicLink()) summaries.push(...await this.#scan(join(root, entry.name)));
    }
    return summaries.sort(newestFirst);
  }

  /** Find the file with the exact session ID, optionally scoped to a working directory. */
  async find(id: string, cwd?: string): Promise<string | undefined> {
    return (await this.list(cwd)).find((session) => session.id === id)?.path;
  }

  async #storage(cwd: string) {
    const agentDir = piPath(cwd, this.#env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"));
    const root = join(agentDir, "sessions");
    const override = (this.options.sessionDir || this.#env.PI_CODING_AGENT_SESSION_DIR) ||
      await readSessionDirSetting(join(cwd, ".pi", "settings.json")) ||
      await readSessionDirSetting(join(agentDir, "settings.json"));
    return {
      override: override ? piPath(cwd, override) : undefined,
      root,
      defaultBucket: join(root, `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`),
    };
  }

  async #scan(dir: string): Promise<PiSessionSummary[]> {
    const previous = this.#cache.get(dir);
    const current = new Map<string, SessionFileCache>();
    const summaries: PiSessionSummary[] = [];
    for (const name of await readdir(dir).catch(() => [])) {
      if (!name.endsWith(".jsonl")) continue;
      const path = join(dir, name);
      const info = await stat(path, { bigint: true }).catch(() => undefined);
      if (!info?.isFile()) continue;
      let cached = previous?.get(path);
      if (cached?.mtime !== info.mtimeNs || cached.size !== info.size) {
        const body = await readFile(path, "utf8").catch(() => undefined);
        if (body === undefined) continue;
        cached = { mtime: info.mtimeNs, size: info.size, summary: parseSessionSummary(path, body) };
      }
      current.set(path, cached);
      if (cached.summary) summaries.push(cached.summary);
    }
    if (current.size) this.#cache.set(dir, current);
    else this.#cache.delete(dir);
    return summaries;
  }
}

function sameCwd(left: string, right: string): boolean {
  const keys = [resolve(left), resolve(right)].map((path) => process.platform === "win32" ? path.toLowerCase() : path);
  return keys[0] === keys[1];
}

function newestFirst(left: PiSessionSummary, right: PiSessionSummary): number {
  return right.lastActivityAt - left.lastActivityAt;
}
