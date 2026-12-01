import { access } from "node:fs/promises";
import { basename } from "node:path";
import type { components } from "../opencode-api";

export type ConfigShellOption = components["schemas"]["ConfigShell.Option"];

/** Detect available shells on the current platform for `/api/config/shell`. */
export async function detectAvailableShells(): Promise<ConfigShellOption[]> {
  if (process.platform === "win32") return detectWindowsShells();
  return detectPosixShells();
}

/** Return the preferred default shell executable for spawning interactive terminals. */
export async function defaultShellCommand(): Promise<string> {
  if (process.platform === "win32") {
    const detected = await detectWindowsShells();
    return detected[0]?.path ?? process.env.COMSPEC ?? "cmd.exe";
  }
  const envShell = process.env.SHELL;
  if (envShell && (await exists(envShell))) return envShell;
  for (const candidate of ["/bin/zsh", "/bin/bash", "/bin/sh"]) {
    if (await exists(candidate)) return candidate;
  }
  return "/bin/sh";
}

async function detectPosixShells(): Promise<ConfigShellOption[]> {
  const candidates: Array<{ path: string; name?: string }> = [];
  if (process.env.SHELL) candidates.push({ path: process.env.SHELL });
  candidates.push(
    { path: "/bin/zsh", name: "zsh" },
    { path: "/usr/bin/zsh", name: "zsh" },
    { path: "/bin/bash", name: "bash" },
    { path: "/usr/bin/bash", name: "bash" },
    { path: "/usr/bin/fish", name: "fish" },
    { path: "/bin/sh", name: "sh" },
  );

  const seen = new Set<string>();
  const out: ConfigShellOption[] = [];
  for (const item of candidates) {
    if (seen.has(item.path)) continue;
    seen.add(item.path);
    if (!(await exists(item.path))) continue;
    out.push({ path: item.path, name: item.name ?? basename(item.path), acceptable: true });
  }
  return out;
}

async function detectWindowsShells(): Promise<ConfigShellOption[]> {
  const candidates: Array<{ path: string; name: string }> = [
    { path: "C:\\Program Files\\PowerShell\\7\\pwsh.exe", name: "PowerShell 7" },
    { path: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", name: "Windows PowerShell" },
    { path: "C:\\Program Files\\Git\\bin\\bash.exe", name: "Git Bash" },
    { path: process.env.COMSPEC ?? "C:\\Windows\\System32\\cmd.exe", name: "Command Prompt" },
  ];
  const out: ConfigShellOption[] = [];
  for (const item of candidates) {
    if (await exists(item.path)) out.push({ path: item.path, name: item.name, acceptable: true });
  }
  return out;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
