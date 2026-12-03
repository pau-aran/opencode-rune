const plugin = require("@opencode/plugin");

module.exports = plugin.defineWindow((ctx) => {
    const Server = ctx.GetService("Server");
    const Tabs = ctx.GetService("Tabs");

    Server.OnEvent("pi.session.open", { server: "*" }).Connect((event) => {
        const data = event.data;
        if (!data || typeof data !== "object" || typeof data.sessionID !== "string" || data.sessionID === "") {
            return;
        }
        const directory = typeof data.directory === "string" && data.directory !== "" ? data.directory : undefined;
        Tabs.Open({
            server: event.serverId,
            sessionId: data.sessionID,
            directory,
            focus: data.focus === true,
        });
    });
});
