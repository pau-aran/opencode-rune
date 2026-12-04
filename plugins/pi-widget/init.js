// The seam between Pi extensions and Rune plugins (`bridge/docs/extensions.md`): the bridge
// forwards an extension's `ctx.ui.setWidget(key, lines)` as a `pi.widget` event, and this plugin
// draws the open session's widgets as plain lines across the window's foot. It keeps only the
// latest lines per session and key.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

const LINE = Object.freeze({ size: 12, lineHeight: 18, mono: true, color: "text-base", noWrap: true, truncate: true });

module.exports = plugin.defineWindow((ctx) => {
    const Server = ctx.GetService("Server");
    // By session id, then widget key: `{ lines, placement }`.
    let widgets = {};
    const changed = ctx.CreateSignal();

    Server.OnEvent("pi.widget").Connect((event) => {
        const data = event.data;
        if (!data || typeof data !== "object" || typeof data.sessionID !== "string" || typeof data.key !== "string") {
            return;
        }
        const session = widgets[data.sessionID] || {};
        widgets[data.sessionID] = session;
        // JSON `null` lines are a clear.
        if (Array.isArray(data.lines)) {
            const lines = data.lines.filter((line) => typeof line === "string");
            const placement = data.placement === "belowEditor" ? "belowEditor" : "aboveEditor";
            session[data.key] = { lines, placement };
        } else {
            delete session[data.key];
        }
        changed.Fire();
    });

    // Each new connection replays every widget still set (`bridge/docs/extensions.md`), so drop
    // what an earlier connection left: a widget cleared meanwhile is not in the replay.
    Server.OnEvent("server.connected").Connect(() => {
        widgets = {};
        changed.Fire();
    });

    ctx.AddSlot({
        id: "widgets",
        at: "window.bottom",
        render: (view, props) => {
            const sid = props.sessionId || "";
            const session = widgets[sid];
            if (!session || Object.keys(session).length === 0) {
                return null;
            }
            return view.Memo(`pi-widgets-${sid}`, `${changed.Version()}`, () => {
                // Pi's order: the widgets above its editor, then those below; by key within each.
                const keys = Object.keys(session).sort((a, b) => {
                    const pa = session[a].placement;
                    const pb = session[b].placement;
                    if (pa !== pb) {
                        return pa === "aboveEditor" ? -1 : 1;
                    }
                    return a < b ? -1 : a > b ? 1 : 0;
                });
                const rows = [];
                for (const key of keys) {
                    session[key].lines.forEach((line, i) => {
                        rows.push(ui.text(line, LINE, { key: `${key}-${i + 1}` }));
                    });
                }
                return ui.col({ key: "pi-widgets", w: "full", px: 12, py: 6, gap: 0, fill: "bg-base", border: "border-weak" }, rows);
            });
        },
    });
});
