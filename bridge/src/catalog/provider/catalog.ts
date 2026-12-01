import type { components } from "../../opencode-api";

type Schemas = components["schemas"];

/** An OpenCode integration for one Pi provider, with only public connection metadata. */
export type PiIntegration = Schemas["Integration.Info"];

/** Non-secret provider metadata received from the sessionless Pi extension. */
export type PiProvider = {
  id: string;
  name: string;
  key: boolean;
  oauth: boolean;
  connection: { type: "stored"; method: "key" | "oauth" }
    | { type: "environment"; name: string }
    | { type: "unmanaged" };
};

/** Parse the provider catalog widget without accepting credential data from the Pi process. */
export function parsePiProviderCatalog(line: string | undefined): PiProvider[] | undefined {
  let input: unknown;
  try { input = JSON.parse(line ?? ""); } catch { return; }
  if (!Array.isArray(input)) return;
  const providers: PiProvider[] = [];
  for (const row of input) {
    const provider = parsePiProvider(row);
    if (!provider) return;
    providers.push(provider);
  }
  return providers;
}

function parsePiProvider(input: unknown): PiProvider | undefined {
  if (!input || typeof input !== "object" || !("id" in input) || !("name" in input)
    || !("key" in input) || !("oauth" in input) || !("connection" in input)) return;
  const { id, name, key, oauth, connection } = input;
  if (typeof id !== "string" || !id || typeof name !== "string" || typeof key !== "boolean"
    || typeof oauth !== "boolean" || !connection || typeof connection !== "object" || !("type" in connection)) return;
  if (connection.type === "stored" && "method" in connection && (connection.method === "key" || connection.method === "oauth")) {
    return { id, name, key, oauth, connection: { type: "stored", method: connection.method } };
  }
  if (connection.type === "environment" && "name" in connection && typeof connection.name === "string"
    && /^[A-Z][A-Z0-9_]*$/.test(connection.name)) {
    return { id, name, key, oauth, connection: { type: "environment", name: connection.name } };
  }
  if (connection.type === "unmanaged") return { id, name, key, oauth, connection: { type: "unmanaged" } };
}

/** Map Pi's auth methods and connection metadata into Rune's integration catalog. */
export function mapPiIntegration({ id, name, key, oauth, connection }: PiProvider): PiIntegration {
  const methods: PiIntegration["methods"] = [];
  const connections: PiIntegration["connections"] = [];
  if (key) methods.push({ type: "key" });
  if (oauth) methods.push({ type: "oauth", id: "pi-account", label: "Sign in with Pi CLI" });
  if (connection.type === "stored") {
    connections.push({ type: "credential", id, label: connection.method === "key" ? "API key" : "Pi account", method: connection.method });
  }
  if (connection.type === "environment") {
    methods.push({ type: "env", names: [connection.name] });
    connections.push({ type: "env", name: connection.name });
  }
  return { id, name, methods, connections };
}
