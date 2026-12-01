--!strict
local plugin = require("@opencode/plugin")

return plugin.defineWindow(function(ctx)
    local Server = ctx:GetService("Server")
    local Toast = ctx:GetService("Toast")

    -- packages/tui/src/app.tsx: the official TUI uses this event for extension notifications.
    Server:OnEvent("tui.toast.show"):Connect(function(event)
        local data = event.data
        if type(data) ~= "table" or type(data.message) ~= "string" then return end
        local variant = if data.variant == "error" then "error" else "default"
        Toast:Show({ title = data.message, variant = variant })
    end)
end)
