import type { components } from "../opencode-api";
import type { createExtensionUI } from "../translate/extension-ui";
import type { Route } from "./workspace";

type Schemas = components["schemas"];

/** Rune replies to a pending form or dismisses it without an answer. */
export function createFormRoutes(extensionUI: ReturnType<typeof createExtensionUI>) {
  const form = new URLPattern({ pathname: "/api/session/:sessionID/form/:formID" });
  const reply = new URLPattern({ pathname: "/api/session/:sessionID/form/:formID/reply" });
  return [
    { method: "DELETE", pattern: form, handle(request) {
      const { sessionID = "", formID = "" } = form.exec(request.url)?.pathname.groups ?? {};
      return formResponse(formID, extensionUI.cancelForm(sessionID, formID));
    } },
    { method: "POST", pattern: reply, async handle(request) {
      const { sessionID = "", formID = "" } = reply.exec(request.url)?.pathname.groups ?? {};
      const body: unknown = await request.json().catch(() => undefined);
      if (!isObject(body) || !isObject(body.answer)) {
        return Response.json({ _tag: "InvalidRequestError", message: "Expected a form answer object" } satisfies Schemas["InvalidRequestErrorEncoded"], { status: 400 });
      }
      return formResponse(formID, extensionUI.replyForm(sessionID, formID, body.answer));
    } },
  ] satisfies Route[];
}

function formResponse(id: string, result: ReturnType<ReturnType<typeof createExtensionUI>["replyForm"]>) {
  switch (result) {
    case "settled": return new Response(null, { status: 204 });
    case "not-found": return Response.json({ _tag: "FormNotFoundError", id, message: "Pending Pi form not found" } satisfies Schemas["FormNotFoundErrorEncoded"], { status: 404 });
    case "invalid-answer": return Response.json({ _tag: "FormInvalidAnswerError", id, message: "Answer does not match the Pi dialog field" } satisfies Schemas["FormInvalidAnswerErrorEncoded"], { status: 400 });
  }
}

function isObject(input: unknown): input is Record<string, unknown> {
  return input !== null && typeof input === "object" && !Array.isArray(input);
}
