import { realpath } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";

export interface GitResult {
  ok: boolean;
  code: number;
  stdout: string;
  stderr: string;
}

/** Run the `git` CLI with an argument array and non-interactive prompts disabled. */
export async function runGit(cwd: string, args: string[]): Promise<GitResult> {
  try {
    const proc = Bun.spawn(["git", ...args], {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { ok: code === 0, code, stdout, stderr };
  } catch (error) {
    return { ok: false, code: -1, stdout: "", stderr: String(error) };
  }
}

/** Extract `location[directory]` from a request URL, falling back to `process.cwd()`. */
export function requestDirectory(url: URL): string {
  const requested = url.searchParams.get("location[directory]");
  return requested && isAbsolute(requested) ? resolve(requested) : process.cwd();
}

/** Resolve symlinks on an existing directory path, falling back to lexical normalization. */
export async function resolveRealDirectory(dir: string): Promise<string> {
  const normalized = resolve(dir);
  try {
    return await realpath(normalized);
  } catch {
    return normalized;
  }
}

/** Return the git worktree root for `dir`, or `undefined` outside a git repository. */
export async function gitTopLevel(dir: string): Promise<string | undefined> {
  const result = await runGit(dir, ["rev-parse", "--show-toplevel"]);
  if (!result.ok) return undefined;
  const root = result.stdout.trim();
  return root ? resolveRealDirectory(root) : undefined;
}

/** List worktree directories for a git repository (main worktree first). */
export async function gitWorktreeDirs(dir: string): Promise<string[]> {
  const result = await runGit(dir, ["worktree", "list", "--porcelain"]);
  if (!result.ok) return [];
  const dirs: string[] = [];
  for (const line of result.stdout.split(/\r?\n/)) {
    if (!line.startsWith("worktree ")) continue;
    const raw = line.slice("worktree ".length).trim();
    if (raw) dirs.push(await resolveRealDirectory(raw));
  }
  return dirs;
}

/** Return the current symbolic branch name, or `undefined` when detached or outside git. */
export async function gitCurrentBranch(dir: string): Promise<string | undefined> {
  const result = await runGit(dir, ["symbolic-ref", "--short", "HEAD"]);
  if (!result.ok) return undefined;
  return result.stdout.trim() || undefined;
}
