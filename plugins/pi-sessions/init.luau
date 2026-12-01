--!strict
local plugin = require("@opencode/plugin")

return plugin.defineWindow(function(ctx)
    local Server = ctx:GetService("Server")
    local Tabs = ctx:GetService("Tabs")

    Server:OnEvent("pi.session.open", { server = "*" }):Connect(function(event)
        local data = event.data
        if type(data) ~= "table" or type(data.sessionID) ~= "string" or data.sessionID == "" then
            return
        end
        local directory: string? = if type(data.directory) == "string" and data.directory ~= ""
            then data.directory
            else nil
        local focus = data.focus == true
        Tabs:Open({
            server = event.serverId,
            sessionId = data.sessionID,
            directory = directory,
            focus = focus,
        })
    end)
end)
