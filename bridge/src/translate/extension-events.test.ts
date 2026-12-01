import { expect, test } from "bun:test";
import type { PiRpcEvent } from "../pi/index";
import { piExtensionEvent } from "./extension-events";

test("A recorded Pi extension turn forwards its widgets, title and custom message as pi.* events", async () => {
  const text = await Bun.file(new URL("./fixtures/pi-extension-turn.jsonl", import.meta.url)).text();
  // SAFETY: committed fixture lines are recorded Pi RPC events from a test extension, with the system prompt removed.
  const events = text.trim().split("\n").map(line => JSON.parse(line) as PiRpcEvent);
  expect(events.flatMap(event => piExtensionEvent("ses_fixture", event) ?? [])).toEqual([
    { type: "pi.widget", data: { sessionID: "ses_fixture", key: "seam", lines: ["seam widget: session started", "no turns yet"], placement: "aboveEditor" } },
    { type: "pi.widget", data: { sessionID: "ses_fixture", key: "seam-below", lines: ["below the editor"], placement: "belowEditor" } },
    {
      type: "pi.widget",
      data: {
        sessionID: "ses_fixture", key: "seam", placement: "aboveEditor",
        lines: ["seam widget from a Pi extension", "turns ended: 1", "at 2026-12-01T05:53:25.017Z"],
      },
    },
    { type: "pi.title", data: { sessionID: "ses_fixture", title: "pi seam - 1" } },
    {
      type: "pi.message",
      data: { sessionID: "ses_fixture", customType: "seam-note", content: "seam custom message", display: true, details: { turns: 1 } },
    },
  ]);
});

test("A widget without lines is forwarded as a clear", () => {
  const event: PiRpcEvent = { type: "extension_ui_request", id: "1", method: "setWidget", widgetKey: "seam", widgetLines: undefined };
  expect(piExtensionEvent("ses_x", event)).toEqual({
    type: "pi.widget", data: { sessionID: "ses_x", key: "seam", lines: null, placement: "aboveEditor" },
  });
});
