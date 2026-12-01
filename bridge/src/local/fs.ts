import { watch as fsWatch, type FSWatcher } from "node:fs";
import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { EventBus } from "../events";
import type { components } from "../opencode-api";

type Schemas = components["schemas"];
export type FileSystemEntry = Schemas["FileSystem.Entry"];

export type ContainedResult =
  | { ok: true; realRoot: string; realPath: string; relativePath: string }
  | { ok: false; reason: "outside" | "not-found" };

export type ReadFileResult =
  | { ok: true; realRoot: string; bytes: Uint8Array }
  | { ok: false; reason: "outside" | "not-found" | "not-file" | "bad-path" };

export type ListDirResult =
  | { ok: true; realRoot: string; entries: FileSystemEntry[] }
  | { ok: false; reason: "outside" | "not-found" | "not-dir" };

const IGNORED_FIND_DIRS = new Set([".git", "node_modules"]);
const MAX_FIND_SCAN = 20_000;

/** Check whether `target` stays inside `root` (both already resolved). */
export function isWithinDirectory(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** Resolve `inputPath` relative to `rootDir`, ensuring the symlink-resolved target stays inside `rootDir`. */
export async function resolveContained(rootDir: string, inputPath: string): Promise<ContainedResult> {
  if (inputPath.includes("\0")) return { ok: false, reason: "outside" };
  let realRoot: string;
  try {
    realRoot = await realpath(resolve(rootDir));
  } catch {
    return { ok: false, reason: "not-found" };
  }

  const candidate = inputPath === "" || inputPath === "."
    ? realRoot
    : isAbsolute(inputPath)
      ? resolve(inputPath)
      : resolve(realRoot, inputPath);

  if (!isWithinDirectory(realRoot, candidate)) return { ok: false, reason: "outside" };

  let realTarget: string;
  try {
    realTarget = await realpath(candidate);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return { ok: false, reason: "not-found" };
    return { ok: false, reason: "outside" };
  }

  if (!isWithinDirectory(realRoot, realTarget)) return { ok: false, reason: "outside" };
  const rel = toPosixPath(relative(realRoot, realTarget));
  return { ok: true, realRoot, realPath: realTarget, relativePath: rel };
}

/** List direct children of `subPath` (or the root) inside `rootDir`, with trailing `/` on directories. */
export async function listDirectory(rootDir: string, subPath?: string): Promise<ListDirResult> {
  const resolved = await resolveContained(rootDir, subPath ?? ".");
  if (!resolved.ok) return resolved;

  const info = await stat(resolved.realPath);
  if (!info.isDirectory()) return { ok: false, reason: "not-dir" };

  const dirents = await readdir(resolved.realPath, { withFileTypes: true });
  const entries: FileSystemEntry[] = [];
  for (const dirent of dirents) {
    const entryFull = join(resolved.realPath, dirent.name);
    let isDir = dirent.isDirectory();
    if (dirent.isSymbolicLink()) {
      try {
        const targetReal = await realpath(entryFull);
        if (!isWithinDirectory(resolved.realRoot, targetReal)) continue;
        isDir = (await stat(targetReal)).isDirectory();
      } catch {
        continue;
      }
    }
    const rel = toPosixPath(relative(resolved.realRoot, entryFull));
    entries.push({ path: isDir ? `${rel}/` : rel, type: isDir ? "directory" : "file" });
  }

  entries.sort((a, b) => {
    if (a.type !== b.type) return a.type === "directory" ? -1 : 1;
    return a.path.localeCompare(b.path, undefined, { sensitivity: "base" });
  });
  return { ok: true, realRoot: resolved.realRoot, entries };
}

/** Read raw file bytes for a URL-encoded relative path inside `rootDir`, rejecting escapes and directories. */
export async function readFileBytes(rootDir: string, rawSubPath: string): Promise<ReadFileResult> {
  const decoded = decodePathSegments(rawSubPath);
  if (decoded === undefined) return { ok: false, reason: "bad-path" };

  const resolved = await resolveContained(rootDir, decoded);
  if (!resolved.ok) return resolved;

  const info = await stat(resolved.realPath);
  if (!info.isFile()) return { ok: false, reason: "not-file" };

  const bytes = await readFile(resolved.realPath);
  return { ok: true, realRoot: resolved.realRoot, bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) };
}

/** Search files and/or directories inside `rootDir` matching `query`. */
export async function findFiles(
  rootDir: string,
  options: { query: string; type?: "file" | "directory"; limit?: number },
): Promise<{ ok: true; realRoot: string; entries: FileSystemEntry[] } | { ok: false; reason: "outside" | "not-found" }> {
  const resolved = await resolveContained(rootDir, ".");
  if (!resolved.ok) return resolved;

  const limit = Math.max(1, Math.min(500, options.limit ?? 100));
  const needle = options.query.trim().toLowerCase();
  const visitedDirs = new Set<string>([resolved.realRoot]);
  const queue: string[] = [resolved.realRoot];
  const scored: Array<{ entry: FileSystemEntry; score: number }> = [];
  let scanned = 0;

  while (queue.length > 0 && scanned < MAX_FIND_SCAN) {
    const current = queue.shift()!;
    let dirents;
    try {
      dirents = await readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const dirent of dirents) {
      if (scanned >= MAX_FIND_SCAN) break;
      scanned += 1;
      if (IGNORED_FIND_DIRS.has(dirent.name)) continue;

      const full = join(current, dirent.name);
      let isDir = dirent.isDirectory();
      let realEntry = full;
      if (dirent.isSymbolicLink()) {
        try {
          realEntry = await realpath(full);
          if (!isWithinDirectory(resolved.realRoot, realEntry)) continue;
          isDir = (await stat(realEntry)).isDirectory();
        } catch {
          continue;
        }
      }

      if (isDir && !visitedDirs.has(realEntry)) {
        visitedDirs.add(realEntry);
        queue.push(realEntry);
      }

      const kind: FileSystemEntry["type"] = isDir ? "directory" : "file";
      if (options.type && options.type !== kind) continue;

      const rel = toPosixPath(relative(resolved.realRoot, full));
      const score = scoreMatch(rel, needle);
      if (score === undefined) continue;
      scored.push({ entry: { path: isDir ? `${rel}/` : rel, type: kind }, score });
    }
  }

  scored.sort((a, b) => a.score - b.score || a.entry.path.length - b.entry.path.length || a.entry.path.localeCompare(b.entry.path));
  return { ok: true, realRoot: resolved.realRoot, entries: scored.slice(0, limit).map((item) => item.entry) };
}

/** Manages per-file OS watchers and emits `filesystem.changed` SSE events on changes. */
export class FileWatcher {
  private watches = new Map<string, { watcher: FSWatcher; timer?: ReturnType<typeof setTimeout> }>();

  constructor(private events: EventBus) {}

  /** Start watching a relative file path inside `rootDir` (idempotent). */
  async watch(rootDir: string, relPath: string): Promise<"ok" | "outside" | "not-found"> {
    const resolved = await resolveContained(rootDir, relPath);
    if (!resolved.ok) return resolved.reason;

    const key = `${resolved.realRoot}\0${resolved.relativePath}`;
    if (this.watches.has(key)) return "ok";

    try {
      const entry: { watcher: FSWatcher; timer?: ReturnType<typeof setTimeout> } = {
        watcher: fsWatch(resolved.realPath, () => {
          if (entry.timer) clearTimeout(entry.timer);
          entry.timer = setTimeout(() => {
            entry.timer = undefined;
            void this.emitChange(resolved.realRoot, resolved.realPath, resolved.relativePath);
          }, 50);
        }),
      };
      entry.watcher.on("error", () => {
        this.drop(key);
      });
      this.watches.set(key, entry);
      return "ok";
    } catch {
      return "not-found";
    }
  }

  /** Stop watching a relative file path inside `rootDir`. */
  async unwatch(rootDir: string, relPath: string): Promise<void> {
    const resolved = await resolveContained(rootDir, relPath);
    if (!resolved.ok) return;
    this.drop(`${resolved.realRoot}\0${resolved.relativePath}`);
  }

  /** Close all open file watchers. */
  closeAll(): void {
    for (const key of [...this.watches.keys()]) this.drop(key);
  }

  private async emitChange(realRoot: string, realPath: string, relativePath: string): Promise<void> {
    let exists = true;
    try {
      await lstat(realPath);
    } catch {
      exists = false;
    }
    this.events.publish(
      "filesystem.changed",
      { file: relativePath, event: exists ? "change" : "unlink" },
      undefined,
      { directory: realRoot },
    );
  }

  private drop(key: string): void {
    const entry = this.watches.get(key);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    entry.watcher.close();
    this.watches.delete(key);
  }
}

function decodePathSegments(raw: string): string | undefined {
  if (!raw) return undefined;
  const parts: string[] = [];
  for (const segment of raw.split("/")) {
    if (!segment) continue;
    try {
      const decoded = decodeURIComponent(segment);
      if (decoded.includes("/") || decoded.includes("\\") || decoded.includes("\0")) return undefined;
      parts.push(decoded);
    } catch {
      return undefined;
    }
  }
  return parts.length > 0 ? parts.join(sep) : undefined;
}

function scoreMatch(relPath: string, needle: string): number | undefined {
  if (!needle) return 0;
  const lower = relPath.toLowerCase();
  const base = basename(lower);
  if (base === needle) return 0;
  if (base.startsWith(needle)) return 1;
  if (base.includes(needle)) return 2;
  if (lower.includes(needle)) return 3;
  // Subsequence fuzzy match
  let pos = 0;
  for (let i = 0; i < lower.length && pos < needle.length; i++) {
    if (lower[i] === needle[pos]) pos += 1;
  }
  return pos === needle.length ? 4 : undefined;
}

function toPosixPath(p: string): string {
  return sep === "/" ? p : p.split(sep).join("/");
}
