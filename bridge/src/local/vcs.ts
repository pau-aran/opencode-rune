import { readFile, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type { components } from "../opencode-api";
import { gitCurrentBranch, gitTopLevel, runGit } from "./git";

type Schemas = components["schemas"];
export type VcsInfo = Schemas["Vcs.Info"];
export type VcsFileStatus = Schemas["Vcs.FileStatus"];
export type VcsBase = Schemas["Vcs.Base"];
export type FileDiffInfo = Schemas["FileDiff.Info"];
export type VcsDiffMode = Schemas["Vcs.Mode"];
export type VcsUntrackedMode = Schemas["Vcs.Untracked"];

const MAX_UNTRACKED_DIFF_BYTES = 1024 * 1024;

/** Return VCS provider and current/default branch metadata for `dir`. */
export async function getVcsInfo(dir: string): Promise<VcsInfo> {
  const root = await gitTopLevel(dir);
  if (!root) return { branch: {} };

  const current = await gitCurrentBranch(dir);
  const def = await gitDefaultBranch(root, current);
  const branch: VcsInfo["branch"] = {};
  if (current) branch.current = current;
  if (def) branch.default = def;
  return { provider: "git", branch };
}

/** Return the default comparison base branch and commit ref for `dir`, or `null` outside git. */
export async function getVcsBase(dir: string): Promise<VcsBase | null> {
  const root = await gitTopLevel(dir);
  if (!root) return null;
  const current = await gitCurrentBranch(dir);
  const name = await gitDefaultBranch(root, current);
  if (!name) return null;
  const refRes = await runGit(root, ["rev-parse", "--verify", name]);
  if (!refRes.ok) return null;
  const ref = refRes.stdout.trim();
  return ref ? { name, ref, source: "default" } : null;
}

/** Initialize a git repository in `dir`. */
export async function initVcs(dir: string): Promise<boolean> {
  return (await runGit(dir, ["init"])).ok;
}

/** List local and remote git branches matching optional `search`, capped at `limit`. */
export async function getVcsBranches(dir: string, search?: string, limit = 50): Promise<string[]> {
  const root = await gitTopLevel(dir);
  if (!root) return [];

  const result = await runGit(root, [
    "for-each-ref",
    "--sort=-committerdate",
    "--format=%(refname:short)",
    "refs/heads",
    "refs/remotes",
  ]);
  if (!result.ok) return [];

  const needle = search?.trim().toLowerCase() ?? "";
  const seen = new Set<string>();
  const out: string[] = [];
  const cap = Math.max(1, Math.min(200, limit));
  for (const raw of result.stdout.split(/\r?\n/)) {
    const name = raw.trim();
    if (!name || name === "HEAD" || name.endsWith("/HEAD")) continue;
    if (seen.has(name)) continue;
    seen.add(name);
    if (needle && !name.toLowerCase().includes(needle)) continue;
    out.push(name);
    if (out.length >= cap) break;
  }
  return out;
}

/** Return working-tree file statuses with line addition/deletion counts for `dir`. */
export async function getVcsStatus(dir: string): Promise<VcsFileStatus[]> {
  const diffs = await getVcsDiff(dir, { mode: "working", untracked: "files", context: 0 });
  return diffs.map(({ file, additions, deletions, status }) => ({ file, additions, deletions, status }));
}

/** Compute per-file unified diffs for working tree, branch, or committed modes. */
export async function getVcsDiff(
  dir: string,
  options: { mode: VcsDiffMode; base?: string; context?: number; untracked?: VcsUntrackedMode },
): Promise<FileDiffInfo[]> {
  const root = await gitTopLevel(dir);
  if (!root) return [];

  const context = Math.max(0, Math.min(100, options.context ?? 3));
  const hasHead = (await runGit(root, ["rev-parse", "--verify", "HEAD"])).ok;
  const pathspec = diffPathspec(root, dir);

  if (options.mode === "working") {
    const tracked = await workingTrackedDiffs(root, hasHead, context, pathspec);
    const untracked = await workingUntrackedDiffs(root, options.untracked ?? "files", pathspec);
    return [...tracked, ...untracked];
  }

  if (!hasHead) return [];
  const baseRef = options.base?.trim() || (await gitDefaultBranch(root, await gitCurrentBranch(dir)));
  if (!baseRef) return [];

  const mergeBaseRes = await runGit(root, ["merge-base", baseRef, "HEAD"]);
  const compareRef = mergeBaseRes.ok ? mergeBaseRes.stdout.trim() : baseRef;
  if (!compareRef) return [];

  const diffArgs = options.mode === "committed"
    ? ["-c", "core.quotepath=false", "diff", "--no-ext-diff", "--no-color", "--src-prefix=a/", "--dst-prefix=b/", `-U${context}`, `${compareRef}..HEAD`, "--", pathspec]
    : ["-c", "core.quotepath=false", "diff", "--no-ext-diff", "--no-color", "--src-prefix=a/", "--dst-prefix=b/", `-U${context}`, compareRef, "--", pathspec];
  const tracked = parseGitDiff((await runGit(root, diffArgs)).stdout);
  if (options.mode === "committed") return tracked;
  const untracked = await workingUntrackedDiffs(root, options.untracked ?? "files", pathspec);
  return [...tracked, ...untracked];
}

async function workingTrackedDiffs(root: string, hasHead: boolean, context: number, pathspec: string): Promise<FileDiffInfo[]> {
  const base = ["-c", "core.quotepath=false", "diff", "--no-ext-diff", "--no-color", "--src-prefix=a/", "--dst-prefix=b/", `-U${context}`];
  if (hasHead) {
    const res = await runGit(root, [...base, "HEAD", "--", pathspec]);
    return res.ok ? parseGitDiff(res.stdout) : [];
  }
  const staged = await runGit(root, [...base, "--cached", "--", pathspec]);
  return staged.ok ? parseGitDiff(staged.stdout) : [];
}

async function workingUntrackedDiffs(
  root: string,
  mode: VcsUntrackedMode,
  pathspec: string,
): Promise<FileDiffInfo[]> {
  const flag = mode === "folders" ? "-unormal" : "-uall";
  const status = await runGit(root, ["status", "--porcelain=v1", flag, "-z", "--", pathspec]);
  if (!status.ok || !status.stdout) return [];

  const entries: FileDiffInfo[] = [];
  const parts = status.stdout.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const item = parts[i];
    if (!item || !item.startsWith("?? ")) continue;
    const file = item.slice(3);
    if (!file) continue;
    if (file.endsWith("/")) {
      entries.push({ file, patch: "", additions: 0, deletions: 0, status: "added" });
    } else {
      entries.push(await buildUntrackedFileDiff(root, file));
    }
  }
  return entries;
}

async function buildUntrackedFileDiff(root: string, relFile: string): Promise<FileDiffInfo> {
  const fullPath = join(root, ...relFile.split("/"));
  try {
    const info = await stat(fullPath);
    if (!info.isFile() || info.size > MAX_UNTRACKED_DIFF_BYTES) {
      return {
        file: relFile,
        patch: `diff --git a/${relFile} b/${relFile}\nnew file mode 100644\nBinary files /dev/null and b/${relFile} differ\n`,
        additions: 0,
        deletions: 0,
        status: "added",
      };
    }
    const buf = await readFile(fullPath);
    if (buf.includes(0)) {
      return {
        file: relFile,
        patch: `diff --git a/${relFile} b/${relFile}\nnew file mode 100644\nBinary files /dev/null and b/${relFile} differ\n`,
        additions: 0,
        deletions: 0,
        status: "added",
      };
    }
    const text = buf.toString("utf8");
    if (text.length === 0) {
      return {
        file: relFile,
        patch: `diff --git a/${relFile} b/${relFile}\nnew file mode 100644\n`,
        additions: 0,
        deletions: 0,
        status: "added",
      };
    }
    const hasTrailingNewline = text.endsWith("\n");
    const lines = hasTrailingNewline ? text.slice(0, -1).split("\n") : text.split("\n");
    const body = lines.map((line) => `+${line}`).join("\n");
    const noNewline = hasTrailingNewline ? "\n" : "\n\\ No newline at end of file\n";
    const patch = [
      `diff --git a/${relFile} b/${relFile}`,
      "new file mode 100644",
      "--- /dev/null",
      `+++ b/${relFile}`,
      `@@ -0,0 +1,${lines.length} @@`,
      `${body}${noNewline}`,
    ].join("\n");
    return { file: relFile, patch, additions: lines.length, deletions: 0, status: "added" };
  } catch {
    return { file: relFile, patch: "", additions: 0, deletions: 0, status: "added" };
  }
}

/** Parse combined `git diff` output into per-file `FileDiff.Info` records. */
export function parseGitDiff(raw: string): FileDiffInfo[] {
  if (!raw.trim()) return [];
  const chunks = raw.split(/(?=^diff --git )/m).filter((chunk) => chunk.startsWith("diff --git "));
  const diffs: FileDiffInfo[] = [];

  for (const patch of chunks) {
    const lines = patch.split("\n");
    const file = extractDiffPath(lines);
    if (!file) continue;

    let status: FileDiffInfo["status"] = "modified";
    let additions = 0;
    let deletions = 0;
    let inHunk = false;

    for (const line of lines) {
      if (line.startsWith("new file mode ")) status = "added";
      else if (line.startsWith("deleted file mode ")) status = "deleted";
      else if (line.startsWith("@@ ")) inHunk = true;
      else if (inHunk) {
        if (line.startsWith("+") && !line.startsWith("+++ ")) additions += 1;
        else if (line.startsWith("-") && !line.startsWith("--- ")) deletions += 1;
      }
    }
    diffs.push({ file, patch, additions, deletions, status });
  }
  return diffs;
}

function extractDiffPath(lines: string[]): string | undefined {
  for (const line of lines) {
    if (line.startsWith("+++ b/")) return unquoteGitPath(line.slice(6));
    if (line.startsWith("--- a/") && lines.some((l) => l === "+++ /dev/null")) {
      return unquoteGitPath(line.slice(6));
    }
    if (line.startsWith("@@ ")) break;
  }
  const header = lines[0]?.match(/^diff --git a\/(.+?) b\/(.+)$/);
  return header ? unquoteGitPath(header[2]!) : undefined;
}

function unquoteGitPath(raw: string): string {
  if (!raw.startsWith('"') || !raw.endsWith('"')) return raw;
  return raw.slice(1, -1).replace(/\\(.)/g, "$1");
}

async function gitDefaultBranch(root: string, fallback?: string): Promise<string | undefined> {
  const remoteHead = await runGit(root, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  if (remoteHead.ok) {
    const name = remoteHead.stdout.trim().replace(/^origin\//, "");
    if (name) return name;
  }
  for (const candidate of ["main", "master"]) {
    if ((await runGit(root, ["show-ref", "--verify", "--quiet", `refs/heads/${candidate}`])).ok) {
      return candidate;
    }
  }
  return fallback;
}

function diffPathspec(root: string, dir: string): string {
  const rel = relative(root, dir);
  if (!rel || rel.startsWith("..")) return ".";
  return sep === "/" ? rel : rel.split(sep).join("/");
}
