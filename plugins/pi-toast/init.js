const plugin = require("@opencode/plugin");

module.exports = plugin.defineWindow((ctx) => {
    const Server = ctx.GetService("Server");
    const Toast = ctx.GetService("Toast");

    // packages/tui/src/app.tsx: the official TUI uses this event for extension notifications.
    Server.OnEvent("tui.toast.show").Connect((event) => {
        const data = event.data;
        if (!data || typeof data !== "object" || typeof data.message !== "string") return;
        const variant = data.variant === "error" ? "error" : "default";
        Toast.Show({ title: data.message, variant });
    });
});
