import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PiRpc, type PiRpcOptions } from "../pi/index";
import { buildCatalogSnapshot, type CatalogSnapshot } from "./map";
import { parsePiProviderCatalog, type PiProvider } from "./pi-provider-catalog";
import providerProbeSource from "./pi-provider-probe.ts" with { type: "text" };

const DEFAULT_TTL_MS = 60_000;

export type CatalogStoreOptions = {
  ttlMs?: number;
  now?: () => number;
  rpc?: Omit<PiRpcOptions, "cwd" | "onEvent">;
  probe?: (cwd: string) => Promise<CatalogSnapshot>;
};

type CachedCatalog = {
  snapshot: CatalogSnapshot;
  expiresAt: number;
};

/** Spawn a sessionless Pi process to read models, thinking levels, default model, and commands. */
export async function probePiCatalog(
  directory: string,
  rpcOptions?: Omit<PiRpcOptions, "cwd" | "onEvent">,
): Promise<CatalogSnapshot> {
  const cwd = await existingDirectory(directory);
  // Materialize the extension for Pi even when the bridge is a compiled Bun executable.
  const scratch = await mkdtemp(join(tmpdir(), "pi-rune-catalog-"));
  const extension = join(scratch, "pi-provider-probe.ts");
  let rpc: PiRpc | undefined;
  let providers: PiProvider[] | undefined;
  try {
    // SAFETY: Bun's text import returns source, but TypeScript checks the module's normal export.
    await writeFile(extension, providerProbeSource as unknown as string);
    rpc = PiRpc.spawn({
      ...rpcOptions,
      cwd,
      args: [...(rpcOptions?.args ?? []), "--no-session", "--extension", extension],
      onEvent: (event) => {
        if (event.type === "extension_ui_request" && event.method === "setWidget"
          && event.widgetKey === "pi-rune-provider-catalog") {
          providers = parsePiProviderCatalog(event.widgetLines?.[0]);
        }
      },
    });
    const state = await rpc.ready;
    const [modelsRes, levelsRes, commandsRes] = await Promise.all([
      rpc.request({ type: "get_available_models" }),
      rpc.request({ type: "get_available_thinking_levels" }),
      rpc.request({ type: "get_commands" }),
    ]);
    return buildCatalogSnapshot({
      state,
      models: modelsRes.data.models,
      providers,
      thinkingLevels: levelsRes.data.levels,
      commands: commandsRes.data.commands,
    });
  } finally {
    await rpc?.close();
    await rm(scratch, { recursive: true, force: true });
  }
}

/** Per-directory cache over sessionless Pi catalog probes with in-flight deduplication and TTL. */
export class CatalogStore {
  #ttlMs: number;
  #now: () => number;
  #probe: (cwd: string) => Promise<CatalogSnapshot>;
  #cache = new Map<string, CachedCatalog>();
  #inFlight = new Map<string, Promise<CatalogSnapshot>>();

  constructor(options: CatalogStoreOptions = {}) {
    this.#ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.#now = options.now ?? Date.now;
    this.#probe = options.probe ?? ((cwd) => probePiCatalog(cwd, options.rpc));
  }

  /** Return the cached catalog for `directory`, probing Pi once if missing or expired. */
  get(directory = process.cwd()): Promise<CatalogSnapshot> {
    const key = resolve(directory);
    const cached = this.#cache.get(key);
    if (cached && this.#now() < cached.expiresAt) return Promise.resolve(cached.snapshot);

    const pending = this.#inFlight.get(key);
    if (pending) return pending;

    const load = this.#probe(key).then((snapshot) => {
      this.#cache.set(key, { snapshot, expiresAt: this.#now() + this.#ttlMs });
      return snapshot;
    }).finally(() => {
      this.#inFlight.delete(key);
    });
    this.#inFlight.set(key, load);
    return load;
  }

  /** Drop cached snapshots for one directory or for all directories. */
  invalidate(directory?: string): void {
    if (directory === undefined) this.#cache.clear();
    else this.#cache.delete(resolve(directory));
  }
}

async function existingDirectory(directory: string): Promise<string> {
  try {
    if ((await stat(directory)).isDirectory()) return directory;
  } catch {
    // Fall back when Rune passes a draft directory that has not been created on disk yet.
  }
  return process.cwd();
}
