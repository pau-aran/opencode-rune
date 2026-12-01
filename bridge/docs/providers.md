# Pi providers and models in Rune

Open **Settings → Providers**. Select **Connect** for a popular provider, or **Show more providers** for the full list. The **+** beside the model picker's search opens the same Connect dialog.

- **API key:** Select **API key** and save it. Rune uses the same Pi credentials as the terminal. To disconnect, remove the stored key from the provider's account menu. If the provider also gets credentials from the environment or `models.json`, those still work after removal.
- **Account sign-in:** Run `pi auth login <provider>` in a terminal, or add `--no-browser` for an alternative method where Pi offers one. Pi's prompts and callbacks do not have a structured CLI handoff to Rune, so the bridge returns `501` for OAuth attempts. Use the terminal also for key methods that ask for more than a single key. Reopen Connect or Settings → Providers after the catalog cache expires (up to 60 seconds) to see changes made in the terminal.
- **Models:** Settings → Models shows the available Pi model catalog. Its switches save Rune's picker visibility, not Pi's settings. Pi's scoped models (`enabledModels`) are the models the picker shows by default; the others stay in search and in Settings → Models. A switch you set in Rune wins over Pi's scope; Rune never edits `enabledModels`. See `pi-config.md`.
- **Custom providers:** Define them in Pi's `models.json` as usual. An extension-only provider can appear in the catalog even if `pi auth login` does not load the extension; use Pi's interactive `/login` for those providers.

## Bridge wiring

The sessionless Pi RPC probe loads a temporary extension (not installed in the user's agent directory) for provider names, auth capabilities, and non-secret connection metadata. The extension asks the running Pi about its built-ins and registered providers, including ids in `models.json` that have no cached models yet. `/api/integration` lists both connected and unconnected providers, while `/api/provider` lists connected providers only; Rune assumes every provider row is connected. Models still come from `get_available_models`.

The bridge uses `pi auth login <provider> --api-key` in a private PTY, `pi auth check --provider <provider> --json --no-refresh`, and `pi auth logout <provider>`. The bridge does not write `auth.json` itself or expose its contents. After a credential write it invalidates every cached and in-flight catalog and sends the global integration, provider, model, and agent update events. A Pi subprocess already running a session can have its own older model snapshot until it is recycled; a new session reads the new catalog.
