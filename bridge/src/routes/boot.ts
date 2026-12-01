import type { paths } from "../opencode-api";

type BootPath = "/api/session" | "/api/session/active" | "/api/config";

type BootResponses = {
  [P in BootPath]: paths[P]["get"]["responses"][200]["content"]["application/json"];
};

/** Read-only boot responses before the bridge has a Pi session or workspace routes. */
export const bootResponses = {
  "/api/session": () => ({ data: [], cursor: {} }),
  "/api/session/active": () => ({ data: {} }),
  "/api/config": () => [],
} satisfies { [P in BootPath]: () => BootResponses[P] };
