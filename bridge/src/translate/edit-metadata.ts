import type { components } from "../opencode-api";

type FileDiff = components["schemas"]["FileDiff.Info"];

/** Project Pi's successful edit patch as OpenCode file metadata for the Rune edit card. */
export function openCodeEditMetadata(tool: string, path: unknown, result: unknown): { files: [FileDiff] } | undefined {
  if (tool !== "edit" || typeof path !== "string" || !path || !result || typeof result !== "object" || !("details" in result)) return;
  const { details } = result;
  if (!details || typeof details !== "object" || !("patch" in details) || typeof details.patch !== "string") return;
  const { patch } = details;
  const lines = patch.split("\n");
  const firstHunk = lines.findIndex(line => line.startsWith("@@ "));
  if (firstHunk === -1) return;
  let additions = 0;
  let deletions = 0;
  for (const line of lines.slice(firstHunk + 1)) {
    if (line.startsWith("+")) additions++;
    if (line.startsWith("-")) deletions++;
  }
  // packages/core/src/tool/plugin/edit.ts emits metadata.files for the changed file;
  // crates/session-view/src/tools/files.rs uses it to show the file and diff.
  return { files: [{ file: path, patch, additions, deletions, status: "modified" }] };
}
