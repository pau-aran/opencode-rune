// Settings › Pi packages: list, install, remove, and discover Pi packages via the bridge's
// `/api/pi/packages*` routes (running unmodified `pi list|install|remove` and npm search).

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const machine = require("@self/machine");

const PI_PACKAGES_URL = "https://pi.dev/packages";
const POLL_SECONDS = 0.8;

const SECTION_TITLE = Object.freeze({
    size: 14,
    weight: "medium",
    lineHeight: 20,
    color: "text-strong",
});

const ROW_TITLE = Object.freeze({
    size: 14,
    weight: "medium",
    lineHeight: 20,
    color: "text-strong",
    noWrap: true,
    truncate: true,
});

const ROW_BODY = Object.freeze({
    size: 13,
    weight: "regular",
    lineHeight: 18,
    color: "text-weak",
    wrap: true,
});

const MUTED_SMALL = Object.freeze({
    size: 12,
    weight: "regular",
    lineHeight: 16,
    color: "text-weaker",
    wrap: true,
});

const MONO_LINE = Object.freeze({
    size: 12,
    weight: "regular",
    lineHeight: 16,
    mono: true,
    color: "text-weak",
    wrap: true,
});

const DANGER_TEXT = Object.freeze({
    size: 13,
    weight: "regular",
    lineHeight: 18,
    color: "status-danger-strong",
    role: "alert",
    wrap: true,
});

const SUCCESS_TEXT = Object.freeze({
    size: 13,
    weight: "medium",
    lineHeight: 18,
    color: "status-success",
    wrap: true,
});

const CARD = Object.freeze({ w: "full", pad: 16, radius: 6, fill: "surface-1", border: "border-weak" });

function asString(v) {
    return typeof v === "string" ? v : null;
}

function isObject(v) {
    return v != null && typeof v === "object";
}

function asLines(v) {
    return Array.isArray(v) ? v.filter((item) => typeof item === "string") : [];
}

function parseInstalled(raw) {
    if (!Array.isArray(raw)) {
        return [];
    }
    return raw
        .filter((item) => isObject(item) && typeof item.source === "string")
        .map((item) => ({
            source: item.source,
            scope: item.scope === "project" ? "project" : "user",
            filtered: item.filtered === true,
            installedPath: asString(item.installedPath),
        }));
}

function parseRegistry(raw) {
    if (!Array.isArray(raw)) {
        return [];
    }
    return raw
        .filter((item) => isObject(item) && typeof item.name === "string" && typeof item.source === "string")
        .map((item) => ({
            name: item.name,
            source: item.source,
            version: asString(item.version) || "",
            description: asString(item.description) || "",
            author: asString(item.author),
            url: asString(item.url),
        }));
}

function parseOperation(raw) {
    if (!isObject(raw) || typeof raw.status !== "string") {
        return null;
    }
    const status = raw.status;
    if (status === "idle") {
        return { status: "idle" };
    }
    const action = raw.action === "remove" ? "remove" : "install";
    const source = asString(raw.source) || "";
    const id = asString(raw.id) || "";
    const lines = asLines(raw.lines);
    if (status === "running" || status === "done") {
        return { status, id, action, source, lines };
    }
    if (status === "error") {
        return {
            status: "error",
            id: id !== "" ? id : null,
            action,
            source,
            message: asString(raw.error) || "Package operation failed.",
            lines,
        };
    }
    return null;
}

function tailLines(lines, limit) {
    return lines.length <= limit ? lines : lines.slice(lines.length - limit);
}

function formatCount(n) {
    const s = String(Math.floor(n));
    let out = "";
    for (let i = 0; i < s.length; i++) {
        out += s[i];
        const rem = s.length - i - 1;
        if (rem > 0 && rem % 3 === 0) {
            out += ",";
        }
    }
    return out;
}

module.exports = plugin.defineWindow((ctx) => {
    const Server = ctx.GetService("Server");
    const System = ctx.GetService("System");
    const Toast = ctx.GetService("Toast");
    const Layout = ctx.GetService("Layout");

    const installEditor = ctx.CreateEditor("");
    const searchEditor = ctx.CreateEditor("");
    const rev = ctx.CreateSignal();

    const state = machine.create();
    let opened = false;
    let pollTask = null;
    let dispatch = null;

    function cancelPoll() {
        if (pollTask) {
            task.cancel(pollTask);
        }
        pollTask = null;
    }

    function schedulePoll() {
        cancelPoll();
        pollTask = task.delay(POLL_SECONDS, () => {
            pollTask = null;
            dispatch({ type: "op.poll" });
        });
    }

    function responseError(res, fallback) {
        if (!res) {
            return fallback;
        }
        if (isObject(res.json) && typeof res.json.message === "string" && res.json.message !== "") {
            return res.json.message;
        }
        if (typeof res.error === "string" && res.error !== "") {
            return res.error;
        }
        return fallback;
    }

    function ok(res) {
        return res && res.ok && isObject(res.json);
    }

    async function fetchInstalled() {
        const res = await Server.RequestAsync("GET", "/api/pi/packages");
        if (ok(res)) {
            dispatch({
                type: "installed.loaded",
                packages: parseInstalled(res.json.packages),
                op: parseOperation(res.json.operation),
            });
        } else {
            dispatch({ type: "installed.failed", message: responseError(res, "Could not list installed Pi packages.") });
        }
    }

    async function fetchStatus() {
        const res = await Server.RequestAsync("GET", "/api/pi/packages/status");
        if (ok(res)) {
            const op = parseOperation(res.json.operation);
            if (op) {
                dispatch({ type: "op.event", op });
            }
        } else if (state.op.status === "running") {
            schedulePoll();
        }
    }

    async function postOperation(action, source) {
        const path = action === "install" ? "/api/pi/packages/install" : "/api/pi/packages/remove";
        const res = await Server.RequestAsync("POST", path, { source });
        const op = ok(res) ? parseOperation(res.json.operation) : null;
        if (op) {
            dispatch({ type: "op.accepted", op });
            return;
        }
        dispatch({ type: "op.failed", action, source, message: responseError(res, `Could not ${action} ${source}.`) });
    }

    async function searchRegistry(query, seq) {
        const encoded = Server.EncodeUri(query);
        const res = await Server.RequestAsync("GET", `/api/pi/packages/search?q=${encoded}&size=20`);
        if (ok(res)) {
            const total = typeof res.json.total === "number" ? res.json.total : 0;
            dispatch({ type: "search.loaded", seq, total, packages: parseRegistry(res.json.packages) });
        } else {
            dispatch({ type: "search.failed", seq, message: responseError(res, "Could not search npm Pi packages.") });
        }
    }

    function runEffect(effect) {
        switch (effect.type) {
            case "fetch-installed":
                task.spawn(fetchInstalled);
                break;
            case "fetch-status":
                task.spawn(fetchStatus);
                break;
            case "post-install":
                task.spawn(postOperation, "install", effect.source);
                break;
            case "post-remove":
                task.spawn(postOperation, "remove", effect.source);
                break;
            case "search-registry":
                task.spawn(searchRegistry, effect.query, effect.seq);
                break;
            case "schedule-poll":
                schedulePoll();
                break;
            case "cancel-poll":
                cancelPoll();
                break;
            case "clear-install-field":
                installEditor.SetText("");
                break;
            case "toast-success":
                Toast.Success(effect.title, effect.description);
                break;
            case "toast-error":
                Toast.Error(effect.title, effect.description);
                break;
        }
    }

    const queue = [];
    let draining = false;
    dispatch = (event) => {
        queue.push(event);
        if (draining) {
            return;
        }
        draining = true;
        while (queue.length > 0) {
            for (const effect of machine.step(state, queue.shift())) {
                runEffect(effect);
            }
        }
        draining = false;
        rev.Fire();
    };

    Server.OnEvent("pi.packages").Connect((event) => {
        const data = event.data;
        if (!isObject(data)) {
            return;
        }
        const op = parseOperation(data.operation);
        if (!op) {
            return;
        }
        const packages = Array.isArray(data.packages) ? parseInstalled(data.packages) : null;
        dispatch({ type: "op.event", op, packages });
    });

    Server.Connected.Connect((connected) => {
        if (connected && opened) {
            dispatch({ type: "server.connected" });
        }
    });

    installEditor.Changed.Connect(() => rev.Fire());
    searchEditor.Changed.Connect(() => rev.Fire());

    ctx.Disposing.Connect(() => cancelPoll());

    function dismissButton(v) {
        return ui.button({
            key: "pi-packages-op-dismiss",
            text: "Dismiss",
            variant: "ghost",
            size: "small",
            onPress: v.Handler(() => dispatch({ type: "op.dismissed" })),
        });
    }

    function logBlock(lines, limit, prefix) {
        const nodes = tailLines(lines, limit).map((line, i) => ui.text(line, MONO_LINE, { key: `${prefix}-${i + 1}` }));
        return ui.col({ w: "full", gap: 2, pad: 8, radius: 4, fill: "bg-base" }, nodes);
    }

    function renderOpBanner(v) {
        const op = state.op;
        if (op.status === "idle") {
            return null;
        }
        if (op.status === "submitting" || op.status === "running") {
            const verb = op.action === "install" ? "Installing" : "Removing";
            const children = [
                ui.row({ w: "full", gap: 8, align: "center" }, [
                    ui.loader({ size: 16 }),
                    ui.text(`${verb} ${op.source}...`, ROW_TITLE),
                ]),
            ];
            if (op.status === "running" && op.lines.length > 0) {
                children.push(logBlock(op.lines, 5, "pi-op-line"));
            }
            return ui.col(
                {
                    key: "pi-packages-op-progress",
                    w: "full",
                    gap: 8,
                    pad: 12,
                    radius: 6,
                    fill: "surface-1",
                    border: "border-weak",
                    role: "status",
                },
                children
            );
        }
        if (op.status === "done") {
            const verb = op.action === "install" ? "Installed" : "Removed";
            return ui.row(
                {
                    key: "pi-packages-op-done",
                    w: "full",
                    gap: 12,
                    pad: 12,
                    radius: 6,
                    fill: "status-success-bg",
                    align: "center",
                    role: "status",
                },
                [
                    ui.col({ grow: 1, shrink: true, minW: 0, gap: 2 }, [
                        ui.text(`${verb} ${op.source}`, SUCCESS_TEXT),
                        ui.text("Provider and model catalogs were refreshed.", MUTED_SMALL),
                    ]),
                    dismissButton(v),
                ]
            );
        }
        // op.status === "error"
        const verb = op.action === "install" ? "Install failed" : "Remove failed";
        const errChildren = [
            ui.row({ w: "full", gap: 12, align: "center" }, [
                ui.col({ grow: 1, shrink: true, minW: 0, gap: 2 }, [
                    ui.text(`${verb}: ${op.source}`, DANGER_TEXT),
                    ui.text(op.message, DANGER_TEXT),
                ]),
                dismissButton(v),
            ]),
        ];
        if (op.lines.length > 0) {
            errChildren.push(logBlock(op.lines, 4, "pi-op-err"));
        }
        return ui.col(
            { key: "pi-packages-op-error", w: "full", gap: 8, pad: 12, radius: 6, fill: "status-danger-bg", role: "alert" },
            errChildren
        );
    }

    function renderInstallSection(v, busy) {
        const submittingInstall = state.op.status === "submitting" && state.op.action === "install";
        return ui.col({ key: "pi-packages-install-section", w: "full", gap: 8 }, [
            ui.text("Install package", SECTION_TITLE),
            ui.col({ ...CARD, gap: 8 }, [
                ui.row({ w: "full", gap: 8, align: "center" }, [
                    ui.field({
                        key: "pi-packages-install-input",
                        editor: installEditor,
                        placeholder: "npm:@scope/package, git:github.com/owner/repo, or /path/to/package",
                        grow: 1,
                        shrink: true,
                        minW: 0,
                        mono: true,
                        disabled: busy,
                        onSubmit: v.Handler((event) => {
                            dispatch({ type: "install.requested", source: (event && event.text) || installEditor.Text() });
                        }),
                    }),
                    ui.button({
                        key: "pi-packages-install-submit",
                        text: "Install",
                        icon: "plus",
                        variant: "primary",
                        disabled: busy,
                        loading: submittingInstall,
                        onPress: v.Handler(() => dispatch({ type: "install.requested", source: installEditor.Text() })),
                    }),
                ]),
                ui.text("Runs `pi install` and refreshes providers, models, skills, and commands.", MUTED_SMALL),
            ]),
        ]);
    }

    function retryCard(v, key, message, retryKey, onRetry) {
        return ui.col({ ...CARD, key, gap: 8 }, [
            ui.text(message, DANGER_TEXT),
            ui.row({ gap: 8 }, [
                ui.button({ key: retryKey, text: "Retry", variant: "neutral", size: "small", onPress: v.Handler(onRetry) }),
            ]),
        ]);
    }

    function loadingCard(key, label) {
        return ui.row({ ...CARD, key, gap: 8, align: "center" }, [ui.loader({ size: 16 }), ui.text(label, ROW_BODY)]);
    }

    function emptyCard(key, title, body) {
        return ui.col({ ...CARD, key, gap: 4 }, [ui.text(title, ROW_TITLE), ui.text(body, ROW_BODY)]);
    }

    function installedRow(v, busy, pkg, idx) {
        const source = pkg.source;
        const removingThis = machine.isBusy(state) && state.op.action === "remove" && state.op.source === source;
        const titleRow = [ui.text(source, ROW_TITLE), ui.badge({ text: pkg.scope === "project" ? "Project" : "User" })];
        if (pkg.filtered) {
            titleRow.push(ui.badge({ text: "Filtered" }));
        }
        const meta = [ui.row({ gap: 8, align: "center", wrap: true }, titleRow)];
        if (pkg.installedPath) {
            meta.push(ui.text(pkg.installedPath, MONO_LINE));
        }
        return ui.row({ key: `pi-installed-row-${idx}`, w: "full", py: 14, gap: 12, align: "center" }, [
            ui.col({ grow: 1, shrink: true, minW: 0, gap: 4 }, meta),
            ui.button({
                key: `pi-installed-remove-${idx}`,
                text: "Remove",
                icon: "outline-trash",
                variant: "neutral",
                size: "small",
                disabled: busy,
                loading: removingThis,
                onPress: v.Handler(() => dispatch({ type: "remove.requested", source })),
            }),
        ]);
    }

    function renderInstalledSection(v, busy) {
        const inst = state.installed;
        const packages = machine.installedList(state);
        const header = ui.row({ w: "full", gap: 8, align: "center" }, [
            ui.text(`Installed packages (${packages.length})`, SECTION_TITLE),
            ui.spacer(),
            ui.button({
                key: "pi-packages-refresh",
                text: "Refresh",
                variant: "ghost",
                size: "small",
                disabled: busy || inst.status === "loading",
                onPress: v.Handler(() => dispatch({ type: "refresh" })),
            }),
        ]);

        let content;
        if (inst.status === "loading" && packages.length === 0) {
            content = loadingCard("pi-packages-installed-loading", "Loading installed packages...");
        } else if (inst.status === "error" && packages.length === 0) {
            content = retryCard(v, "pi-packages-installed-error", inst.message, "pi-packages-installed-retry", () =>
                dispatch({ type: "refresh" })
            );
        } else if (packages.length === 0) {
            content = emptyCard(
                "pi-packages-installed-empty",
                "No Pi packages installed.",
                "Install a package above or pick one from npm below."
            );
        } else {
            const rows = packages.map((pkg, i) => installedRow(v, busy, pkg, i + 1));
            content = ui.settingsList({ key: "pi-packages-installed-list", catalog: true }, rows);
        }

        return ui.col({ key: "pi-packages-installed-section", w: "full", gap: 8 }, [header, content]);
    }

    function discoverRow(v, busy, pkg, idx) {
        const source = pkg.source;
        const installingThis = machine.isBusy(state) && state.op.action === "install" && state.op.source === source;
        const titleParts = [ui.text(pkg.name, ROW_TITLE)];
        if (pkg.version !== "") {
            titleParts.push(ui.badge({ text: `v${pkg.version}` }));
        }
        if (pkg.author) {
            titleParts.push(ui.text(`by ${pkg.author}`, MUTED_SMALL));
        }
        const copyParts = [ui.row({ gap: 8, align: "center", wrap: true }, titleParts)];
        if (pkg.description !== "") {
            copyParts.push(ui.text(pkg.description, ROW_BODY));
        }
        const actions = [];
        if (pkg.url) {
            const pkgUrl = pkg.url;
            actions.push(
                ui.button({
                    key: `pi-discover-link-${idx}`,
                    icon: "arrow-up-right",
                    label: `Open ${pkg.name}`,
                    variant: "ghost",
                    size: "small",
                    onPress: v.Handler(() => System.OpenExternal(pkgUrl)),
                })
            );
        }
        if (machine.isInstalled(state, pkg)) {
            actions.push(ui.badge({ text: "Installed" }));
        } else {
            actions.push(
                ui.button({
                    key: `pi-discover-install-${idx}`,
                    text: "Install",
                    icon: "plus",
                    variant: "neutral",
                    size: "small",
                    disabled: busy,
                    loading: installingThis,
                    onPress: v.Handler(() => dispatch({ type: "install.requested", source })),
                })
            );
        }
        return ui.row({ key: `pi-discover-row-${idx}`, w: "full", py: 14, gap: 12, align: "center" }, [
            ui.col({ grow: 1, shrink: true, minW: 0, gap: 4 }, copyParts),
            ui.row({ gap: 6, align: "center" }, actions),
        ]);
    }

    function renderDiscoverSection(v, busy) {
        const reg = state.registry;
        const results = machine.registryList(state);
        const countLabel = reg.status !== "idle" && reg.total > 0 ? `${formatCount(reg.total)} on npm` : "keywords:pi-package";

        const header = ui.row({ w: "full", gap: 8, align: "center" }, [
            ui.text("Discover packages", SECTION_TITLE),
            ui.badge({ text: countLabel }),
            ui.spacer(),
            ui.button({
                key: "pi-packages-open-site",
                text: "pi.dev/packages",
                icon: "arrow-up-right",
                variant: "ghost",
                size: "small",
                onPress: v.Handler(() => System.OpenExternal(PI_PACKAGES_URL)),
            }),
        ]);

        const search = () => dispatch({ type: "search.requested", query: searchEditor.Text() });
        const searchRow = ui.row({ w: "full", gap: 8, align: "center" }, [
            ui.field({
                key: "pi-packages-search-input",
                editor: searchEditor,
                icon: "magnifying-glass",
                clearable: searchEditor.Text() !== "",
                placeholder: "Search npm Pi packages (e.g. provider, theme, skill)...",
                grow: 1,
                shrink: true,
                minW: 0,
                onSubmit: v.Handler((event) => {
                    dispatch({ type: "search.requested", query: (event && event.text) || searchEditor.Text() });
                }),
            }),
            ui.button({
                key: "pi-packages-search-submit",
                text: "Search",
                variant: "neutral",
                loading: reg.status === "loading",
                onPress: v.Handler(search),
            }),
        ]);

        let listNode;
        if (reg.status === "loading" && results.length === 0) {
            listNode = loadingCard("pi-packages-discover-loading", "Searching npm for Pi packages...");
        } else if (reg.status === "error" && results.length === 0) {
            listNode = retryCard(v, "pi-packages-discover-error", reg.message, "pi-packages-discover-retry", search);
        } else if (results.length === 0) {
            listNode = emptyCard(
                "pi-packages-discover-empty",
                "No matching Pi packages found.",
                "Try a broader search term or browse pi.dev/packages."
            );
        } else {
            const rows = results.map((pkg, i) => discoverRow(v, busy, pkg, i + 1));
            listNode = ui.settingsList({ key: "pi-packages-discover-list", catalog: true }, rows);
        }

        return ui.col({ key: "pi-packages-discover-section", w: "full", gap: 12 }, [header, searchRow, listNode]);
    }

    function renderPage(v) {
        if (!opened) {
            opened = true;
            task.delay(0, () => dispatch({ type: "page.opened" }));
        }
        const busy = machine.isBusy(state);
        const sections = [];
        const banner = renderOpBanner(v);
        if (banner) {
            sections.push(banner);
        }
        sections.push(renderInstallSection(v, busy));
        sections.push(renderInstalledSection(v, busy));
        sections.push(renderDiscoverSection(v, busy));
        return ui.col({ key: "pi-packages-page", w: "full", gap: 24 }, sections);
    }

    ctx.AddSettingsPage({
        id: "packages",
        icon: "cube",
        title: "Pi packages",
        description: "Install, remove, and browse Pi packages that add providers, extensions, skills, and themes.",
        entries: [
            {
                id: "pi-packages-install-section",
                title: "Install Pi package",
                description: "Install a Pi package from npm, git, or a local path",
                keywords: "pi packages install npm git provider extension skill theme",
            },
            {
                id: "pi-packages-installed-section",
                title: "Installed Pi packages",
                description: "Manage installed Pi packages",
                keywords: "pi packages installed remove list",
            },
            {
                id: "pi-packages-discover-section",
                title: "Discover Pi packages",
                description: "Search npm packages tagged pi-package",
                keywords: "pi packages browse search npm registry pi.dev",
            },
        ],
        renderActions: (v) =>
            ui.button({
                key: "pi-packages-header-browse",
                text: "Browse pi.dev/packages",
                icon: "arrow-up-right",
                variant: "neutral",
                size: "small",
                onPress: v.Handler(() => System.OpenExternal(PI_PACKAGES_URL)),
            }),
        render: (v) => {
            const memoKey = `${rev.Version()}|${installEditor.Version()}|${searchEditor.Version()}`;
            return v.Memo("pi-packages", memoKey, () => renderPage(v));
        },
    });

    ctx.AddCommand({
        id: "open",
        title: "Open Pi packages",
        group: "Settings",
        run: () => Layout.OpenSettings("packages"),
    });
});
