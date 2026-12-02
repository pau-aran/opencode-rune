---
name: pi-rune
description: Spawn, prompt, monitor, and read child Pi Rune sessions in tabs using the `pi-rune` CLI. Use when running inside a Pi Rune session and the user asks to delegate work to another session, open a subsession in another folder or worktree, wait on a child session, read its reply, or inspect running sessions.
---

# Pi Rune sessions

Control sessions on the running Pi bridge through `pi-rune session ...`. Every command prints JSON on stdout (exit `0`), a JSON error on stderr on server/runtime/timeout failure (exit `1`), or a JSON error on stderr on invalid arguments (exit `2`).

## Caller context

The bridge injects your session context into every Pi process it spawns:

```bash
printf '%s\n' "$PI_RUNE_SESSION_ID" "$PI_RUNE_URL" "$PI_RUNE_SERVICE_FILE"
```

- `pi-rune session new` defaults `--parent` to `$PI_RUNE_SESSION_ID`, linking the new session under you in the sidebar. Pass `--parent none` only when the user asks for an independent top-level session.
- `pi-rune session new` defaults `--cwd` to your current working directory. Pass `--cwd <path>` to run a child in another project folder or git worktree.
- `pi-rune session get` without an ID inspects `$PI_RUNE_SESSION_ID`.

## Lifecycle states

Each session is in one of four live states:

- `idle`: ready for input, no unseen completion.
- `working`: a prompt is actively running.
- `blocked`: waiting on a user form/dialog (`pendingForms > 0`). `session prompt` refuses a blocked session (`409 session_blocked`); inspect `session get` and ask the user or wait for them to answer.
- `done`: ready for input with an unseen completion (`unseen: true`, `outcome`: `succeeded` | `interrupted` | `failed`). `session read` does not clear `unseen`; focusing the session (`session open --focus` or viewing it in Pi Rune) marks it `idle`.

## Spawn a child session and wait for its reply

Create a child session, open it as a background tab (keeping user focus in your tab), send its first prompt, and wait for it to settle:

```bash
pi-rune session new \
  --title "Review diff" \
  --cwd "$PWD" \
  --prompt "Review the current git diff and list only actionable findings." \
  --wait --timeout 120000
```

To spawn a child in another project folder or worktree:

```bash
pi-rune session new \
  --title "Inspect backend" \
  --cwd "/path/to/other-repo" \
  --prompt "Summarize the API routes in src/." \
  --wait --timeout 120000
```

Read `.session.id` from the JSON output to follow up later. When `--wait` is passed, the JSON also includes `.status`, `.outcome`, and `.lastReply`.

Flags on `session new`:

- `--cwd <dir>`: working directory (absolute or relative to `$PWD`).
- `--title <text>`: sidebar and tab title.
- `--parent <id|none>`: parent session ID (defaults to `$PI_RUNE_SESSION_ID`; pass `none` for a root session).
- `--prompt <text>`: submit an initial prompt right after creation.
- `--wait`: wait until the prompt settles (`idle`, `done`, or `blocked`).
- `--timeout <ms>`: timeout in milliseconds for `--wait` (omit for indefinite wait).
- `--until <states>`: comma-separated states for `--wait` (only needed for non-default waits such as `blocked`).
- `--no-open`: create the session without opening a tab.
- `--focus`: focus the new tab immediately (omit for background work).
- `--model <provider/model>`: override the model for the new session.

## Run parallel children, wait, and read

Omit `--wait` on `session new` to launch multiple children concurrently, then wait on each and read its reply:

```bash
c1=$(pi-rune session new --title "Docs check" --prompt "Check README links." | jq -r '.session.id')
c2=$(pi-rune session new --title "Other repo" --cwd "/path/to/other" --prompt "Check package.json." | jq -r '.session.id')

pi-rune session wait "$c1" --timeout 120000
pi-rune session wait "$c2" --timeout 120000

pi-rune session read "$c1" --lines 120
pi-rune session read "$c2" --lines 120
```

## Follow up, inspect, open, and stop

```bash
pi-rune session list                          # all sessions with live status and directory
pi-rune session list --parent current         # direct children of this session
pi-rune session list --parent root            # top-level sessions only
pi-rune session list --status working,blocked # filter by live state
pi-rune session get <session-id>              # status, directory, children, pending forms
pi-rune session prompt <session-id> "Now fix the first finding." --wait --timeout 120000
pi-rune session wait <session-id> --until blocked --timeout 60000
pi-rune session read <session-id> --lines 80  # lastReply, sliced lines, recent messages
pi-rune session open <session-id>             # open tab in background
pi-rune session open <session-id> --focus     # open and focus tab (marks seen)
pi-rune session stop <session-id>             # interrupt a running prompt
```

`session prompt` also accepts `-` as the prompt argument to read multiline prompt text from stdin.

`session prompt` to a `working` session steers it: Pi delivers the text after the current turn's tool calls, before its next model call, and the session keeps working. With `--wait` it returns once the whole run settles. A steer sent as the child settles starts a new run for it. If the session is stopped before Pi delivers the steer, the steer is dropped.

## Safety and coordination rules

- Keep user focus untouched: do not pass `--focus` unless the user asked to switch tabs.
- Parse session IDs from JSON output (`.session.id`, `.sessions[].id`). Never guess or reuse IDs from examples.
- If `wait` returns `blocked` or `timeout`, inspect `session get` and `session read` before deciding what to do. A timeout does not mean the prompt was lost; do not blindly resubmit it.
- Do not stop or prompt sessions you did not create unless the user explicitly asked.
