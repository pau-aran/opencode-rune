# The `pi.*` event contract

A Pi extension and a Rune Luau plugin form a pair: the extension writes through Pi's extension API, the bridge forwards what it wrote on `/api/event`, and the plugin draws it. The bridge passes the extension's data through unchanged and keeps no state. Code: `src/translate/extension-events.ts`; example plugin: `../plugins/pi-widget/`.

## Frame

`pi.*` events are outside OpenCode's `V2Event` union. `EventBus.publishExtension` sends them in the usual SSE frame, without `location` or `durable`:

```json
data: {"id":"evt_…","created":1796104405017,"type":"pi.widget","data":{…}}
```

- Events are live only. The bridge does not store or replay them, so a client that connects later misses earlier ones, and Pi does not repeat them when Rune reopens a session.
- `sessionID` is the OpenCode session ID Rune uses (`ses_…`), not the raw Pi ID.
- A plugin receives them with `Server:OnEvent("pi.")` (or a full type such as `"pi.widget"`); `event.data` is the object below. Luau reads JSON `null` as `nil`.

## Events

| Event | From Pi | `data` |
|---|---|---|
| `pi.widget` | `ctx.ui.setWidget(key, lines, { placement })`, which RPC mode sends as `extension_ui_request` `setWidget` | `{ sessionID, key, lines, placement }` |
| `pi.title` | `ctx.ui.setTitle(title)`, sent as `extension_ui_request` `setTitle` | `{ sessionID, title }` |
| `pi.message` | `pi.sendMessage({ customType, … })`: the `message_end` of a `custom` message | `{ sessionID, customType, content, display, details }` |

### `pi.widget`

| Field | Type | Meaning |
|---|---|---|
| `sessionID` | `string` | The session whose Pi process sent it. |
| `key` | `string` | The extension's widget key. A later event with the same key replaces the widget. |
| `lines` | `string[] \| null` | The widget's text lines; `null` clears the widget. RPC mode supports only string arrays: component factories never reach the bridge. |
| `placement` | `"aboveEditor" \| "belowEditor"` | Where Pi's TUI draws it; `"aboveEditor"` when the extension gave none. |

### `pi.title`

| Field | Type | Meaning |
|---|---|---|
| `sessionID` | `string` | The session whose Pi process sent it. |
| `title` | `string` | The terminal title the extension asked for. It is not the session's name (that is `session.renamed`). |

### `pi.message`

Sent on the `message_end` that Pi emits for each custom message it adds to the session. The message is also in Pi's session file, but the bridge does not show custom messages in Rune's transcript (`docs/translation.md`).

| Field | Type | Meaning |
|---|---|---|
| `sessionID` | `string` | The session it was added to. |
| `customType` | `string` | The extension's key for the message kind; a plugin filters on it. |
| `content` | `string \| (TextContent \| ImageContent)[]` | Pi's message content, unchanged. |
| `display` | `boolean` | Whether Pi's TUI shows the message. |
| `details` | `unknown` | The extension's own data, or `null` when it gave none. |

## Example plugin

`../plugins/pi-widget/` keeps the latest lines per session and widget key and draws the open session's widgets in the `window.bottom` slot: above-editor widgets first, then below-editor ones, by key. Rune's plugin contract has no slot beside the composer, so both placements draw at the window's foot.

## Not forwarded here

`notify` and the dialog methods (`select`, `confirm`, `input`, `editor`) use Rune's toasts and forms, not `pi.*` events. `setStatus` and `set_editor_text` are dropped. See [the translation table](translation.md).
