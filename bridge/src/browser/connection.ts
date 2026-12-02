// Runs each session's attachment machine (`machine.ts`): the desktop's `experimental.browser` RPC
// calls and the agent's tool calls come in as events, and the effects go out here, as SSE
// controls, answers to held `attach` calls, timers and settled tool calls.

import { randomUUID } from "node:crypto";
import type { EventBus } from "../events";
import {
  DETACHED, selectConnection, stepAttachment,
  type Attachment, type AttachmentEffect, type AttachmentEvent, type BrowserCommand, type BrowserFailure,
  type BrowserFile, type BrowserOutcome, type BrowserTab, type BrowserTabs, type Settlement,
} from "./machine";

/** The SSE event the desktop reads controls from (`opencode_kit::browser_rpc::CONTROL_EVENT`). */
export const CONTROL_EVENT = "rpc.experimental.browser.control";

/** A tool call's target: the session's attachment and the tab the action names. */
export type BrowserTarget =
  | { ok: false; error: BrowserFailure }
  | { ok: true; tab: BrowserTab | undefined; request: (files: BrowserFile[], signal?: AbortSignal) => Promise<Settlement> };

type Waiter = { resolve: (settlement: Settlement) => void; timer?: ReturnType<typeof setTimeout> };

export type BrowserConnections = ReturnType<typeof createBrowserConnections>;

/** `requestTimeoutMs` replaces the machine's 60 s command timeout (tests). */
export function createBrowserConnections(events: Pick<EventBus, "publishRaw">, options: { requestTimeoutMs?: number } = {}) {
  const sessions = new Map<string, Attachment>();
  const held = new Map<number, (output: "closed" | "replaced") => void>();
  const waiters = new Map<string, Waiter>();
  let nextAttempt = 1;

  function dispatch(sessionID: string, event: AttachmentEvent): void {
    const { state, effects } = stepAttachment(sessions.get(sessionID) ?? DETACHED, event);
    if (state.status === "detached") sessions.delete(sessionID);
    else sessions.set(sessionID, state);
    for (const effect of effects) perform(sessionID, effect);
  }

  function perform(sessionID: string, effect: AttachmentEffect): void {
    switch (effect.type) {
      case "close-attachment":
        held.get(effect.attempt)?.(effect.outcome);
        held.delete(effect.attempt);
        return;
      case "emit-control":
        events.publishRaw(CONTROL_EVENT, effect.control);
        return;
      case "start-timer": {
        const waiter = waiters.get(effect.requestID);
        if (!waiter) return;
        const { connectionID, requestID } = effect;
        waiter.timer = setTimeout(() => dispatch(sessionID, { type: "request.timed-out", connectionID, requestID }), options.requestTimeoutMs ?? effect.ms);
        return;
      }
      case "settle-request": {
        const waiter = waiters.get(effect.requestID);
        if (!waiter) return;
        waiters.delete(effect.requestID);
        clearTimeout(waiter.timer);
        waiter.resolve(effect.settlement);
      }
    }
  }

  function attached(sessionID: string, connectionID: string) {
    const state = sessions.get(sessionID);
    return state?.status === "attached" && state.connectionID === connectionID ? state : undefined;
  }

  return {
    /** The desktop's held `attach`: answers when it closes (`closed`) or another window takes over (`replaced`). */
    attach(sessionID: string, connectionID: string, signal: AbortSignal): Promise<"closed" | "replaced"> {
      const attempt = nextAttempt++;
      const closed = new Promise<"closed" | "replaced">((resolve) => held.set(attempt, resolve));
      dispatch(sessionID, { type: "attach.started", attempt, connectionID });
      const onAbort = () => dispatch(sessionID, { type: "attach.closed", attempt });
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
      return closed.finally(() => signal.removeEventListener("abort", onAbort));
    },

    /** `state`: false when the connection is not the session's attachment. */
    state(sessionID: string, connectionID: string, tabs: BrowserTabs): boolean {
      if (!attached(sessionID, connectionID)) return false;
      dispatch(sessionID, { type: "state.updated", connectionID, tabs });
      return true;
    },

    /** `command`: the dispatched command, while it is still pending. */
    command(sessionID: string, connectionID: string, requestID: string): BrowserCommand | undefined {
      return attached(sessionID, connectionID)?.pending.get(requestID);
    },

    /** `result`: false when the connection is not the session's attachment. */
    result(sessionID: string, connectionID: string, requestID: string, outcome: BrowserOutcome): boolean {
      if (!attached(sessionID, connectionID)) return false;
      dispatch(sessionID, { type: "request.settled", connectionID, requestID, outcome });
      return true;
    },

    /** Whether a desktop holds this session's browser. */
    isAttached(sessionID: string): boolean {
      return sessions.has(sessionID);
    },

    /** The session's attachment and tabs, or why a tool call cannot run. */
    connection(sessionID: string) {
      return selectConnection(sessions.get(sessionID) ?? DETACHED);
    },

    /** Selects the attachment and the action's tab; `request` sends the command to that attachment. */
    target(sessionID: string, action: BrowserCommand["action"]): BrowserTarget {
      const selected = selectConnection(sessions.get(sessionID) ?? DETACHED);
      if (!selected.ok) return selected;
      const tabID = typeof action.tabID === "string" ? action.tabID : undefined;
      const tab = tabID === undefined ? undefined : selected.tabs.tabs.find((candidate) => candidate.id === tabID);
      if (tabID !== undefined && !tab) return { ok: false, error: tabUnavailable(tabID, selected.tabs.tabs) };
      const { connectionID } = selected;
      return {
        ok: true,
        tab,
        request(files, signal) {
          const requestID = randomUUID();
          const settled = new Promise<Settlement>((resolve) => waiters.set(requestID, { resolve }));
          const command: BrowserCommand = { action, ...(tab ? { generation: tab.generation } : {}), files };
          dispatch(sessionID, { type: "request.started", connectionID, requestID, command });
          const onAbort = () => dispatch(sessionID, { type: "request.cancelled", connectionID, requestID });
          signal?.addEventListener("abort", onAbort, { once: true });
          return settled.finally(() => signal?.removeEventListener("abort", onAbort));
        },
      };
    },

    /** Closes every attachment, failing their pending commands. */
    close(): void {
      for (const sessionID of [...sessions.keys()]) dispatch(sessionID, { type: "disposed" });
    },
  };
}

// Lists the session's open tabs, bounded, so the next call can use one directly.
function tabUnavailable(tabID: string, tabs: BrowserTab[]): BrowserFailure {
  const listed = tabs.slice(0, 10).map((tab) => `${tab.id} (${tab.url.length > 100 ? `${tab.url.slice(0, 100)}…` : tab.url})`);
  const more = tabs.length > listed.length ? `, and ${tabs.length - listed.length} more from browser.tabs.list({})` : "";
  return {
    code: "tab_unavailable",
    message: `[browser.tab_unavailable] No open tab in this session has the ID ${tabID}; it was closed or came from another session. ${
      listed.length
        ? `Open tabs: ${listed.join(", ")}${more}. Use one of these IDs`
        : "This session has no open tabs. Open one with browser.tabs.open({ url })"
    }. Never use a request ID, file ID, or element ref as a tabID.`,
  };
}
