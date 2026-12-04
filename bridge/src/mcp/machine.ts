// One catalog server's connection lifecycle. `step` is the only transition; the host (`host.ts`)
// runs the effects it returns: opening and closing MCP clients, saving the switch, publishing.

/** A tool as the server listed it. */
export type McpTool = {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
};

export type McpState =
  /** No stored credential: the server sits in the catalog. */
  | { type: "signed-out" }
  /** Credential stored, switched off. */
  | { type: "disabled" }
  /** Credential stored and on; connects when something needs it. */
  | { type: "idle" }
  | { type: "connecting"; attempt: number }
  | { type: "connected"; attempt: number; tools: McpTool[] }
  /** `auth`: only a fresh sign-in helps; otherwise the next need retries. */
  | { type: "failed"; error: string; auth: boolean };

export type McpEvent =
  | { type: "credential-saved"; enabled: boolean }
  | { type: "credential-removed" }
  | { type: "enable" }
  | { type: "disable" }
  /** Something wants the tools: a status list, a tool sync or a call. `retry` also retries a failure. */
  | { type: "need"; retry: boolean }
  | { type: "opened"; attempt: number; tools: McpTool[] }
  | { type: "open-failed"; attempt: number; error: string; auth: boolean }
  /** A connected client stopped working. */
  | { type: "lost"; attempt: number; error: string; auth: boolean }
  | { type: "shutdown" };

export type McpEffect =
  | { type: "open"; attempt: number }
  | { type: "close"; attempt: number }
  | { type: "save-switch"; enabled: boolean }
  | { type: "changed" };

/** The machine and its attempt counter, so a late answer for an old attempt is recognised. */
export type McpMachine = { state: McpState; attempts: number };

export function initialMachine(credential: { enabled: boolean } | undefined): McpMachine {
  const state: McpState = !credential ? { type: "signed-out" } : credential.enabled ? { type: "idle" } : { type: "disabled" };
  return { state, attempts: 0 };
}

export function step(machine: McpMachine, event: McpEvent): McpEffect[] {
  const { state } = machine;
  const live = "attempt" in state ? [{ type: "close", attempt: state.attempt } as const] : [];
  const go = (next: McpState, ...effects: McpEffect[]): McpEffect[] => {
    machine.state = next;
    return [...effects, { type: "changed" }];
  };
  const open = (): McpEffect[] => {
    machine.attempts += 1;
    return go({ type: "connecting", attempt: machine.attempts }, ...live, { type: "open", attempt: machine.attempts });
  };

  switch (event.type) {
    case "credential-saved":
      return go(event.enabled ? { type: "idle" } : { type: "disabled" }, ...live);
    case "credential-removed":
      return state.type === "signed-out" ? [] : go({ type: "signed-out" }, ...live);
    case "enable":
      return state.type === "disabled" ? go({ type: "idle" }, { type: "save-switch", enabled: true }) : [];
    case "disable":
      return state.type === "signed-out" || state.type === "disabled"
        ? []
        : go({ type: "disabled" }, ...live, { type: "save-switch", enabled: false });
    case "need":
      if (state.type === "idle") return open();
      if (state.type === "failed" && !state.auth && event.retry) return open();
      return [];
    case "opened":
      if (state.type !== "connecting" || state.attempt !== event.attempt) return [{ type: "close", attempt: event.attempt }];
      return go({ type: "connected", attempt: event.attempt, tools: event.tools });
    case "open-failed":
      if (state.type !== "connecting" || state.attempt !== event.attempt) return [];
      return go({ type: "failed", error: event.error, auth: event.auth }, { type: "close", attempt: event.attempt });
    case "lost":
      if (state.type !== "connected" || state.attempt !== event.attempt) return [];
      return event.auth
        ? go({ type: "failed", error: event.error, auth: true }, ...live)
        : go({ type: "idle" }, ...live);
    case "shutdown":
      return state.type === "connecting" || state.type === "connected" ? (machine.state = { type: "idle" }, live) : [];
  }
}
