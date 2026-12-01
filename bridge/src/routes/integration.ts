import type { CatalogStore } from "../catalog/store";
import { requestDirectory } from "../local/git";
import type { components, operations } from "../opencode-api";
import type { CatalogRoute } from "./catalog";

/** Read Rune's provider integration list and individual auth methods from the Pi catalog. */
export function createIntegrationRoutes(catalog: CatalogStore): CatalogRoute[] {
  const list = new URLPattern({ pathname: "/api/integration" });
  const detail = new URLPattern({ pathname: "/api/integration/:integrationID" });
  return [
    { method: "GET", pattern: list, handle: async (request) => {
      const directory = requestDirectory(new URL(request.url));
      const snapshot = await catalog.get(directory).catch(() => undefined);
      if (!snapshot) return catalogUnavailable();
      const body: operations["integration.list"]["responses"][200]["content"]["application/json"] = {
        location: { directory }, data: snapshot.integrations,
      };
      return Response.json(body);
    } },
    { method: "GET", pattern: detail, handle: async (request) => {
      const url = new URL(request.url);
      const id = integrationRouteId(detail, url);
      const directory = requestDirectory(url);
      const snapshot = await catalog.get(directory).catch(() => undefined);
      if (!snapshot) return catalogUnavailable();
      const integration = snapshot.integrations.find(row => row.id === id);
      if (!integration) return integrationNotFound(id);
      const body: operations["integration.get"]["responses"][200]["content"]["application/json"] = {
        location: { directory }, data: integration,
      };
      return Response.json(body);
    } },
  ];
}

function integrationRouteId(pattern: URLPattern, url: URL): string {
  try { return decodeURIComponent(pattern.exec(url)?.pathname.groups.integrationID ?? ""); }
  catch { return ""; }
}

function integrationNotFound(id: string): Response {
  const body: components["schemas"]["IntegrationNotFoundErrorEncoded"] = {
    _tag: "IntegrationNotFoundError", integrationID: id, message: "Pi provider not found",
  };
  return Response.json(body, { status: 404 });
}

function catalogUnavailable(): Response {
  const body: components["schemas"]["ServiceUnavailableErrorEncoded"] = {
    _tag: "ServiceUnavailableError", message: "Pi catalog is unavailable",
  };
  return Response.json(body, { status: 503 });
}
