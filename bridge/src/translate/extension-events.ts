// Pi extension output as namespaced `pi.*` events on `/api/event` (docs/extensions.md).
// Generic passthrough: the bridge forwards what an extension sent and keeps no state.

import type { CustomMessageEntry } from "@earendil-works/pi-coding-agent";
import type { PiRpcEvent } from "../pi/index";

/** `pi.widget`: an extension set (`lines`) or cleared (`null`) the widget under `key`. */
export type PiWidgetEvent = {
  type: "pi.widget";
  data: { sessionID: string; key: string; lines: string[] | null; placement: "aboveEditor" | "belowEditor" };
};

/** `pi.title`: an extension set the session's terminal title. */
export type PiTitleEvent = { type: "pi.title"; data: { sessionID: string; title: string } };

/** `pi.message`: an extension added a `CustomMessage` to the session. */
export type PiMessageEvent = {
  type: "pi.message";
  data: { sessionID: string; customType: string; content: CustomMessageEntry["content"]; display: boolean; details: unknown };
};

/** One forwarded extension event. */
export type PiExtensionEvent = PiWidgetEvent | PiTitleEvent | PiMessageEvent;

/** The `pi.*` event for a Pi RPC event, or nothing when it is not extension output this seam forwards. */
export function piExtensionEvent(sessionID: string, event: PiRpcEvent): PiExtensionEvent | undefined {
  if (event.type === "extension_ui_request" && event.method === "setWidget") {
    const { widgetKey: key, widgetLines, widgetPlacement } = event;
    return { type: "pi.widget", data: { sessionID, key, lines: widgetLines ?? null, placement: widgetPlacement ?? "aboveEditor" } };
  }
  if (event.type === "extension_ui_request" && event.method === "setTitle") {
    return { type: "pi.title", data: { sessionID, title: event.title } };
  }
  if (event.type === "message_end" && event.message.role === "custom") {
    const { customType, content, display, details } = event.message;
    return { type: "pi.message", data: { sessionID, customType, content, display, details: details ?? null } };
  }
}
