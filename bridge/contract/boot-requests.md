# Rune desktop boot requests

Captured on Linux with Rune `0ce0b84f`, `--live`, the isolated sidecar on port
`3084`, and a fresh `RUNE_DIRS_ROOT=/tmp/pi-rune-core`. Repeated identical
requests (especially `/api/info` health probes) are listed once. No prompt was
sent. Query parameters below are decoded for readability; `<draft>` is
`/tmp/pi-rune-core/Documents/Default Project`.

| Request | Status | Bridge response or purpose |
| --- | --- | --- |
| `GET /api/info` | served | Sidecar health; version and PID match the registration. |
| `GET /api/project` | served | Empty project list. Rune requires this read to succeed before it applies the other boot reads. |
| `GET /api/session?limit=120` | served | Empty session page with a cursor object. |
| `GET /api/session/active` | served | Empty `data` map. |
| `GET /api/model` | served | Location and empty models. |
| `GET /api/provider` | served | Location and empty providers. |
| `GET /api/agent` | served | Location and empty agents. |
| `GET /api/config` | served | Empty config entries. |
| `GET /api/location` | served | Default directory and minimal project reference. |
| `GET /api/event` | served | SSE starts with `server.connected`. |
| `GET /api/experimental/flag` | 501 | No experimental flags. |
| `GET /api/integration` | 501 | No integrations. |
| `GET /api/location?location[directory]=<draft>` | served | First-run draft location. |
| `GET /api/agent?location[directory]=<draft>` | served | First-run draft agent list. |
| `GET /api/command?location[directory]=<draft>` | 501 | No command catalog yet. |
| `GET /api/experimental/client-mcp?location[directory]=<draft>&name=rune` | 501 | Client MCP is unsupported. |
| `GET /api/vcs?location[directory]=<draft>` | 501 | VCS is not implemented. |
| `GET /api/worktree?projectID=local_c78cc39e061980a1` | 501 | Worktree inventory is not implemented. The ID is Rune's local project ID for `<draft>`. |

Rune opens a draft tab as part of fresh-profile onboarding. Closing that tab
showed Home without a server-error dialog and additionally requested
`GET /api/session?directory=<draft>&parentID=null&limit=64&order=desc`, which was
**served**. Relaunching the same profile also showed Home directly.
