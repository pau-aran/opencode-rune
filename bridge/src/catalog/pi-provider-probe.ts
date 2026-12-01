import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Report provider capabilities from the running Pi, never resolved credentials or provider settings. */
export default function reportPiProviders(pi: ExtensionAPI) {
  pi.on("session_start", async (_event, { modelRegistry, ui }) => {
    // RPC's model read uses a snapshot, whereas `pi --list-models` awaits availability.
    await modelRegistry.refresh({ allowNetwork: false, signal: AbortSignal.timeout(15_000) });
    const models = modelRegistry.getAll();
    const firstModel = new Map(models.map(model => [model.provider, model]));
    const ids = new Set([
      ...builtinProviders().map(provider => provider.id),
      ...firstModel.keys(),
      ...modelRegistry.getRegisteredProviderIds(),
    ]);
    const providers = [...ids].flatMap(id => {
      const provider = modelRegistry.getProvider(id);
      if (!provider) return [];
      const key = provider.auth.apiKey?.login !== undefined;
      const oauth = provider.auth.oauth !== undefined;
      const auth = modelRegistry.getProviderAuthStatus(id);
      const model = firstModel.get(id);
      const connection = auth.source === "stored" ? {
        type: "stored", method: (model ? modelRegistry.isUsingOAuth(model) : oauth && !key) ? "oauth" : "key",
      } : auth.source === "environment" && auth.label && /^[A-Z][A-Z0-9_]*$/.test(auth.label) ? {
        type: "environment", name: auth.label,
      } : { type: "unmanaged" };
      return [{ id, name: provider.name, key, oauth, connection }];
    });
    ui.setWidget("pi-rune-provider-catalog", [JSON.stringify(providers)]);
  });
}
