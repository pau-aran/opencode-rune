import { stripVTControlCharacters } from "node:util";
import { piBin } from "../../pi/download";
import { resolvePiCommand } from "../../pi/rpc";

/** A credential change via Pi's CLI, without forwarding terminal output or credentials. */
export type PiCredentialChange = { type: "save-key"; provider: string; key: string }
  | { type: "logout"; provider: string };

/** Pi's result for a stored credential change. */
export type PiCredentialResult = "saved" | "removed" | "failed" | "unsupported-prompt" | "extension-only";

type KeyPrompt = { type: "waiting"; output: string } | { type: "sent"; output: string } | { type: "unsupported" } | { type: "unknown-provider" };

function stepKeyPrompt(state: KeyPrompt, chunk: string): { state: KeyPrompt; effect?: "send-key" | "stop" } {
  if (state.type === "unsupported" || state.type === "unknown-provider") return { state };
  const output = (state.output + chunk).slice(-1024);
  const clean = stripVTControlCharacters(output);
  // `pi auth login` loads built-ins and models.json, not extensions (`bridge/docs/providers.md`).
  if (state.type === "waiting" && /Unknown provider\b/i.test(clean)) {
    return { state: { type: "unknown-provider" } };
  }
  // Pi's auth-login CLI writes prompts without a newline. Send a credential only to a key prompt,
  // not to method selectors or to additional account fields (e.g. Cloudflare's account ID).
  const prompt = clean.split(/\r?\n/).at(-1)?.trim() ?? "";
  if (!prompt.endsWith(":")) return { state: { ...state, output } };
  if (state.type === "waiting" && /^Enter .*(?:API key|token):$/i.test(prompt)) {
    return { state: { type: "sent", output: "" }, effect: "send-key" };
  }
  if (/^(?:Select \d|Enter |[A-Z].*(?:ID|URL):)/.test(prompt)) {
    return { state: { type: "unsupported" }, effect: "stop" };
  }
  return { state: { ...state, output } };
}

/** Run Pi's pinned-shape auth commands; use a private PTY only for its interactive key prompt. */
export async function changePiCredential(change: PiCredentialChange): Promise<PiCredentialResult> {
  const env = { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" };
  const cwd = process.cwd();
  const bin = piBin();
  const command = (args: string[]) => {
    const resolved = resolvePiCommand(bin, cwd, env, args);
    return [resolved.command, ...resolved.args];
  };
  try {
    if (change.type === "logout") {
      const process = Bun.spawn(command(["auth", "logout", change.provider]), {
        cwd, env, stdout: "ignore", stderr: "ignore", signal: AbortSignal.timeout(20_000),
      });
      return await process.exited === 0 ? "removed" : "failed";
    }
    const prompt: { current: KeyPrompt } = { current: { type: "waiting", output: "" } };
    const deadline = AbortSignal.timeout(25_000);
    const decoder = new TextDecoder();
    const stop = new AbortController();
    const process = Bun.spawn(command(["auth", "login", change.provider, "--api-key"]), {
      cwd, env, signal: AbortSignal.any([deadline, stop.signal]),
      terminal: {
        data(terminal, bytes) {
          const next = stepKeyPrompt(prompt.current, decoder.decode(bytes, { stream: true }));
          prompt.current = next.state;
          if (next.effect === "send-key") terminal.write(`${change.key}\n`);
          if (next.effect === "stop") stop.abort();
        },
      },
    });
    try {
      const exit = await process.exited;
      if (stop.signal.aborted) return "unsupported-prompt";
      if (prompt.current.type === "unknown-provider") return "extension-only";
      return exit === 0 && await piCredentialReady(command(["auth", "check", "--provider", change.provider, "--json", "--no-refresh"]), cwd, env, deadline)
        ? "saved" : "failed";
    } finally {
      process.terminal?.close();
    }
  } catch {
    return "failed";
  }
}

async function piCredentialReady(command: string[], cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<boolean> {
  const process = Bun.spawn(command, { cwd, env, signal, stdout: "pipe", stderr: "ignore" });
  const [output, exit] = await Promise.all([new Response(process.stdout).text(), process.exited]);
  const status: unknown = JSON.parse(output);
  return exit === 0 && !!status && typeof status === "object" && "status" in status && status.status === "ready";
}
