--!strict
-- The seam between Pi extensions and Rune plugins (`bridge/docs/extensions.md`): the bridge
-- forwards an extension's `ctx.ui.setWidget(key, lines)` as a `pi.widget` event, and this plugin
-- draws the open session's widgets as plain lines across the window's foot. It keeps only the
-- latest lines per session and key.

local plugin = require("@opencode/plugin")
local ui = require("@opencode/ui")

type Widget = { lines: { string }, placement: string }

local LINE = table.freeze({ size = 12, lineHeight = 18, mono = true, color = "text-base", noWrap = true, truncate = true } :: UiTextProps)

return plugin.defineWindow(function(ctx)
    local Server = ctx:GetService("Server")
    local widgets: { [string]: { [string]: Widget } } = {}
    local changed = ctx:CreateSignal()

    Server:OnEvent("pi.widget"):Connect(function(event)
        local data = event.data
        if type(data) ~= "table" or type(data.sessionID) ~= "string" or type(data.key) ~= "string" then
            return
        end
        local session = widgets[data.sessionID] or {}
        widgets[data.sessionID] = session
        -- JSON `null` lines (a clear) arrive as nil.
        if type(data.lines) == "table" then
            session[data.key] = { lines = data.lines, placement = data.placement or "aboveEditor" }
        else
            session[data.key] = nil
        end
        changed:Fire()
    end)

    -- Each new connection replays every widget still set (`bridge/docs/extensions.md`), so drop
    -- what an earlier connection left: a widget cleared meanwhile is not in the replay.
    Server:OnEvent("server.connected"):Connect(function()
        table.clear(widgets)
        changed:Fire()
    end)

    ctx:AddSlot({
        id = "widgets",
        at = "window.bottom",
        render = function(view, props)
            local sid = props.sessionId or ""
            local session = widgets[sid]
            if session == nil or next(session) == nil then
                return nil
            end
            return view:Memo(`pi-widgets-{sid}`, `{changed:Version()}`, function()
                -- Pi's order: the widgets above its editor, then those below; by key within each.
                local keys: { string } = {}
                for key in session do
                    table.insert(keys, key)
                end
                table.sort(keys, function(a, b)
                    local pa, pb = session[a].placement, session[b].placement
                    if pa ~= pb then
                        return pa == "aboveEditor"
                    end
                    return a < b
                end)
                local rows: { ui.Node } = {}
                for _, key in keys do
                    for i, line in session[key].lines do
                        table.insert(rows, ui.text(line, LINE, { key = `{key}-{i}` }))
                    end
                end
                return ui.col({ key = "pi-widgets", w = "full", px = 12, py = 6, gap = 0, fill = "bg-base", border = "border-weak" }, rows)
            end)
        end,
    })
end)
