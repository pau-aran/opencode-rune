--!strict
-- Settings › Pi packages: list, install, remove, and discover Pi packages via the bridge's
-- `/api/pi/packages*` routes (running unmodified `pi list|install|remove` and npm search).

local plugin = require("@opencode/plugin")
local ui = require("@opencode/ui")
local machine = require("@self/machine")

local PI_PACKAGES_URL = "https://pi.dev/packages"
local POLL_SECONDS = 0.8

local SECTION_TITLE: UiTextProps = table.freeze({
    size = 14,
    weight = "medium",
    lineHeight = 20,
    color = "text-strong",
})

local ROW_TITLE: UiTextProps = table.freeze({
    size = 14,
    weight = "medium",
    lineHeight = 20,
    color = "text-strong",
    noWrap = true,
    truncate = true,
})

local ROW_BODY: UiTextProps = table.freeze({
    size = 13,
    weight = "regular",
    lineHeight = 18,
    color = "text-weak",
    wrap = true,
})

local MUTED_SMALL: UiTextProps = table.freeze({
    size = 12,
    weight = "regular",
    lineHeight = 16,
    color = "text-weaker",
    wrap = true,
})

local MONO_LINE: UiTextProps = table.freeze({
    size = 12,
    weight = "regular",
    lineHeight = 16,
    mono = true,
    color = "text-weak",
    wrap = true,
})

local DANGER_TEXT: UiTextProps = table.freeze({
    size = 13,
    weight = "regular",
    lineHeight = 18,
    color = "status-danger-strong",
    role = "alert",
    wrap = true,
})

local SUCCESS_TEXT: UiTextProps = table.freeze({
    size = 13,
    weight = "medium",
    lineHeight = 18,
    color = "status-success",
    wrap = true,
})

local function asString(v: any): string?
    return if type(v) == "string" then v else nil
end

local function asLines(v: any): { string }
    local out: { string } = {}
    if type(v) == "table" then
        for _, item in v do
            if type(item) == "string" then
                table.insert(out, item)
            end
        end
    end
    return out
end

local function parseInstalled(raw: any): { machine.InstalledPackage }
    local out: { machine.InstalledPackage } = {}
    if type(raw) ~= "table" then
        return out
    end
    for _, item in raw do
        if type(item) == "table" and type(item.source) == "string" then
            local scope: machine.PackageScope = if item.scope == "project" then "project" else "user"
            table.insert(out, {
                source = item.source,
                scope = scope,
                filtered = item.filtered == true,
                installedPath = asString(item.installedPath),
            })
        end
    end
    return out
end

local function parseRegistry(raw: any): { machine.RegistryPackage }
    local out: { machine.RegistryPackage } = {}
    if type(raw) ~= "table" then
        return out
    end
    for _, item in raw do
        if type(item) == "table" and type(item.name) == "string" and type(item.source) == "string" then
            table.insert(out, {
                name = item.name,
                source = item.source,
                version = asString(item.version) or "",
                description = asString(item.description) or "",
                author = asString(item.author),
                url = asString(item.url),
            })
        end
    end
    return out
end

local function parseOperation(raw: any): machine.OperationState?
    if type(raw) ~= "table" or type(raw.status) ~= "string" then
        return nil
    end
    local status = raw.status
    if status == "idle" then
        return { status = "idle" }
    end
    local action: machine.Action = if raw.action == "remove" then "remove" else "install"
    local source = asString(raw.source) or ""
    local id = asString(raw.id) or ""
    local lines = asLines(raw.lines)
    if status == "running" then
        return { status = "running", id = id, action = action, source = source, lines = lines }
    elseif status == "done" then
        return { status = "done", id = id, action = action, source = source, lines = lines }
    elseif status == "error" then
        return {
            status = "error",
            id = if id ~= "" then id else nil,
            action = action,
            source = source,
            message = asString(raw.error) or "Package operation failed.",
            lines = lines,
        }
    end
    return nil
end

local function tailLines(lines: { string }, limit: number): { string }
    local n = #lines
    if n <= limit then
        return lines
    end
    local out: { string } = {}
    for i = n - limit + 1, n do
        table.insert(out, lines[i])
    end
    return out
end

local function formatCount(n: number): string
    local s = tostring(math.floor(n))
    local out = ""
    local len = #s
    for i = 1, len do
        out ..= string.sub(s, i, i)
        local rem = len - i
        if rem > 0 and rem % 3 == 0 then
            out ..= ","
        end
    end
    return out
end

return plugin.defineWindow(function(ctx)
    local Server = ctx:GetService("Server")
    local System = ctx:GetService("System")
    local Toast = ctx:GetService("Toast")
    local Layout = ctx:GetService("Layout")

    local installEditor = ctx:CreateEditor("")
    local searchEditor = ctx:CreateEditor("")
    local rev = ctx:CreateSignal()

    local state = machine.create()
    local opened = false
    local pollThread: thread? = nil
    local dispatch: (event: machine.Event) -> ()

    local function cancelPoll()
        if pollThread and pollThread ~= coroutine.running() and coroutine.status(pollThread) == "suspended" then
            task.cancel(pollThread)
        end
        pollThread = nil
    end

    local function schedulePoll()
        cancelPoll()
        pollThread = task.delay(POLL_SECONDS, function()
            pollThread = nil
            dispatch({ type = "op.poll" })
        end)
    end

    local function responseError(res: ServerResponse?, fallback: string): string
        if not res then
            return fallback
        end
        if type(res.json) == "table" and type(res.json.message) == "string" and res.json.message ~= "" then
            return res.json.message
        end
        if type(res.error) == "string" and res.error ~= "" then
            return res.error
        end
        return fallback
    end

    local function runEffect(effect: machine.Effect)
        if effect.type == "fetch-installed" then
            task.spawn(function()
                local res = Server:RequestAsync("GET", "/api/pi/packages")
                if res and res.ok and type(res.json) == "table" then
                    dispatch({
                        type = "installed.loaded",
                        packages = parseInstalled(res.json.packages),
                        op = parseOperation(res.json.operation),
                    })
                else
                    dispatch({
                        type = "installed.failed",
                        message = responseError(res, "Could not list installed Pi packages."),
                    })
                end
            end)
        elseif effect.type == "fetch-status" then
            task.spawn(function()
                local res = Server:RequestAsync("GET", "/api/pi/packages/status")
                if res and res.ok and type(res.json) == "table" then
                    local op = parseOperation(res.json.operation)
                    if op then
                        dispatch({ type = "op.event", op = op })
                    end
                elseif state.op.status == "running" then
                    schedulePoll()
                end
            end)
        elseif effect.type == "post-install" or effect.type == "post-remove" then
            local action: machine.Action = if effect.type == "post-install" then "install" else "remove"
            local path = if action == "install" then "/api/pi/packages/install" else "/api/pi/packages/remove"
            local source = effect.source
            task.spawn(function()
                local res = Server:RequestAsync("POST", path, { source = source })
                if res and res.ok and type(res.json) == "table" then
                    local op = parseOperation(res.json.operation)
                    if op then
                        dispatch({ type = "op.accepted", op = op })
                        return
                    end
                end
                dispatch({
                    type = "op.failed",
                    action = action,
                    source = source,
                    message = responseError(res, `Could not {action} {source}.`),
                })
            end)
        elseif effect.type == "search-registry" then
            local query = effect.query
            local seq = effect.seq
            task.spawn(function()
                local encoded = Server:EncodeUri(query)
                local res = Server:RequestAsync("GET", `/api/pi/packages/search?q={encoded}&size=20`)
                if res and res.ok and type(res.json) == "table" then
                    local total = if type(res.json.total) == "number" then res.json.total else 0
                    dispatch({
                        type = "search.loaded",
                        seq = seq,
                        total = total,
                        packages = parseRegistry(res.json.packages),
                    })
                else
                    dispatch({
                        type = "search.failed",
                        seq = seq,
                        message = responseError(res, "Could not search npm Pi packages."),
                    })
                end
            end)
        elseif effect.type == "schedule-poll" then
            schedulePoll()
        elseif effect.type == "cancel-poll" then
            cancelPoll()
        elseif effect.type == "clear-install-field" then
            installEditor:SetText("")
        elseif effect.type == "toast-success" then
            Toast:Success(effect.title, effect.description)
        elseif effect.type == "toast-error" then
            Toast:Error(effect.title, effect.description)
        end
    end

    local queue: { machine.Event } = {}
    local draining = false
    dispatch = function(event: machine.Event)
        table.insert(queue, event)
        if draining then
            return
        end
        draining = true
        while #queue > 0 do
            local nextEvent = table.remove(queue, 1) :: machine.Event
            for _, effect in machine.step(state, nextEvent) do
                runEffect(effect)
            end
        end
        draining = false
        rev:Fire()
    end

    Server:OnEvent("pi.packages"):Connect(function(event)
        local data = event.data
        if type(data) ~= "table" then
            return
        end
        local op = parseOperation(data.operation)
        if not op then
            return
        end
        local packages = if type(data.packages) == "table" then parseInstalled(data.packages) else nil
        dispatch({ type = "op.event", op = op, packages = packages })
    end)

    Server.Connected:Connect(function(connected)
        if connected and opened then
            dispatch({ type = "server.connected" })
        end
    end)

    installEditor.Changed:Connect(function()
        rev:Fire()
    end)

    searchEditor.Changed:Connect(function()
        rev:Fire()
    end)

    ctx.Disposing:Connect(function()
        cancelPoll()
    end)

    local function renderOpBanner(v: View): UiNode?
        local op = state.op
        if op.status == "idle" then
            return nil
        end
        if op.status == "submitting" or op.status == "running" then
            local verb = if op.action == "install" then "Installing" else "Removing"
            local children: { UiNode } = {
                ui.row({ w = "full", gap = 8, align = "center" }, {
                    ui.loader({ size = 16 }),
                    ui.text(`{verb} {op.source}...`, ROW_TITLE),
                }),
            }
            if op.status == "running" and #op.lines > 0 then
                local logLines: { UiNode } = {}
                for idx, line in tailLines(op.lines, 5) do
                    table.insert(logLines, ui.text(line, MONO_LINE, { key = `pi-op-line-{idx}` }))
                end
                table.insert(children, ui.col({
                    w = "full",
                    gap = 2,
                    pad = 8,
                    radius = 4,
                    fill = "bg-base",
                }, logLines))
            end
            return ui.col({
                key = "pi-packages-op-progress",
                w = "full",
                gap = 8,
                pad = 12,
                radius = 6,
                fill = "surface-1",
                border = "border-weak",
                role = "status",
            }, children)
        end
        if op.status == "done" then
            local verb = if op.action == "install" then "Installed" else "Removed"
            return ui.row({
                key = "pi-packages-op-done",
                w = "full",
                gap = 12,
                pad = 12,
                radius = 6,
                fill = "status-success-bg",
                align = "center",
                role = "status",
            }, {
                ui.col({ grow = 1, shrink = true, minW = 0, gap = 2 }, {
                    ui.text(`{verb} {op.source}`, SUCCESS_TEXT),
                    ui.text("Provider and model catalogs were refreshed.", MUTED_SMALL),
                }),
                ui.button({
                    key = "pi-packages-op-dismiss",
                    text = "Dismiss",
                    variant = "ghost",
                    size = "small",
                    onPress = v:Handler(function()
                        dispatch({ type = "op.dismissed" })
                    end),
                }),
            })
        end
        -- op.status == "error"
        local verb = if op.action == "install" then "Install failed" else "Remove failed"
        local errChildren: { UiNode } = {
            ui.row({ w = "full", gap = 12, align = "center" }, {
                ui.col({ grow = 1, shrink = true, minW = 0, gap = 2 }, {
                    ui.text(`{verb}: {op.source}`, DANGER_TEXT),
                    ui.text(op.message, DANGER_TEXT),
                }),
                ui.button({
                    key = "pi-packages-op-dismiss",
                    text = "Dismiss",
                    variant = "ghost",
                    size = "small",
                    onPress = v:Handler(function()
                        dispatch({ type = "op.dismissed" })
                    end),
                }),
            }),
        }
        if #op.lines > 0 then
            local logLines: { UiNode } = {}
            for idx, line in tailLines(op.lines, 4) do
                table.insert(logLines, ui.text(line, MONO_LINE, { key = `pi-op-err-{idx}` }))
            end
            table.insert(errChildren, ui.col({ w = "full", gap = 2, pad = 8, radius = 4, fill = "bg-base" }, logLines))
        end
        return ui.col({
            key = "pi-packages-op-error",
            w = "full",
            gap = 8,
            pad = 12,
            radius = 6,
            fill = "status-danger-bg",
            role = "alert",
        }, errChildren)
    end

    local function renderInstallSection(v: View, busy: boolean): UiNode
        local submittingInstall = state.op.status == "submitting" and state.op.action == "install"
        local onInstall = v:Handler(function()
            dispatch({ type = "install.requested", source = installEditor:Text() })
        end)
        return ui.col({ key = "pi-packages-install-section", w = "full", gap = 8 }, {
            ui.text("Install package", SECTION_TITLE),
            ui.col({
                w = "full",
                gap = 8,
                pad = 16,
                radius = 6,
                fill = "surface-1",
                border = "border-weak",
            }, {
                ui.row({ w = "full", gap = 8, align = "center" }, {
                    ui.field({
                        key = "pi-packages-install-input",
                        editor = installEditor,
                        placeholder = "npm:@scope/package, git:github.com/owner/repo, or /path/to/package",
                        grow = 1,
                        shrink = true,
                        minW = 0,
                        mono = true,
                        disabled = busy,
                        onSubmit = v:Handler(function(event)
                            dispatch({ type = "install.requested", source = event.text or installEditor:Text() })
                        end),
                    }),
                    ui.button({
                        key = "pi-packages-install-submit",
                        text = "Install",
                        icon = "plus",
                        variant = "primary",
                        disabled = busy,
                        loading = submittingInstall,
                        onPress = onInstall,
                    }),
                }),
                ui.text("Runs `pi install` and refreshes providers, models, skills, and commands.", MUTED_SMALL),
            }),
        })
    end

    local function renderInstalledSection(v: View, busy: boolean): UiNode
        local inst = state.installed
        local packages = machine.installedList(state)
        local header = ui.row({ w = "full", gap = 8, align = "center" }, {
            ui.text(`Installed packages ({#packages})`, SECTION_TITLE),
            ui.spacer(),
            ui.button({
                key = "pi-packages-refresh",
                text = "Refresh",
                variant = "ghost",
                size = "small",
                disabled = busy or inst.status == "loading",
                onPress = v:Handler(function()
                    dispatch({ type = "refresh" })
                end),
            }),
        })

        local content: UiNode
        if inst.status == "loading" and #packages == 0 then
            content = ui.row({
                key = "pi-packages-installed-loading",
                w = "full",
                gap = 8,
                pad = 16,
                radius = 6,
                fill = "surface-1",
                border = "border-weak",
                align = "center",
            }, {
                ui.loader({ size = 16 }),
                ui.text("Loading installed packages...", ROW_BODY),
            })
        elseif inst.status == "error" and #packages == 0 then
            content = ui.col({
                key = "pi-packages-installed-error",
                w = "full",
                gap = 8,
                pad = 16,
                radius = 6,
                fill = "surface-1",
                border = "border-weak",
            }, {
                ui.text(inst.message, DANGER_TEXT),
                ui.row({ gap = 8 }, {
                    ui.button({
                        key = "pi-packages-installed-retry",
                        text = "Retry",
                        variant = "neutral",
                        size = "small",
                        onPress = v:Handler(function()
                            dispatch({ type = "refresh" })
                        end),
                    }),
                }),
            })
        elseif #packages == 0 then
            content = ui.col({
                key = "pi-packages-installed-empty",
                w = "full",
                gap = 4,
                pad = 16,
                radius = 6,
                fill = "surface-1",
                border = "border-weak",
            }, {
                ui.text("No Pi packages installed.", ROW_TITLE),
                ui.text("Install a package above or pick one from npm below.", ROW_BODY),
            })
        else
            local rows: { UiNode } = {}
            for idx, pkg in packages do
                local source = pkg.source
                local removingThis = (state.op.status == "submitting" or state.op.status == "running")
                    and state.op.action == "remove"
                    and state.op.source == source
                local titleRow: { UiNode } = {
                    ui.text(source, ROW_TITLE),
                    ui.badge({ text = if pkg.scope == "project" then "Project" else "User" }),
                }
                if pkg.filtered then
                    table.insert(titleRow, ui.badge({ text = "Filtered" }))
                end
                local meta: { UiNode } = {
                    ui.row({ gap = 8, align = "center", wrap = true }, titleRow),
                }
                if pkg.installedPath and pkg.installedPath ~= "" then
                    table.insert(meta, ui.text(pkg.installedPath, MONO_LINE))
                end
                table.insert(rows, ui.row({
                    key = `pi-installed-row-{idx}`,
                    w = "full",
                    py = 14,
                    gap = 12,
                    align = "center",
                }, {
                    ui.col({ grow = 1, shrink = true, minW = 0, gap = 4 }, meta),
                    ui.button({
                        key = `pi-installed-remove-{idx}`,
                        text = "Remove",
                        icon = "outline-trash",
                        variant = "neutral",
                        size = "small",
                        disabled = busy,
                        loading = removingThis,
                        onPress = v:Handler(function()
                            dispatch({ type = "remove.requested", source = source })
                        end),
                    }),
                }))
            end
            content = ui.settingsList({ key = "pi-packages-installed-list", catalog = true }, rows)
        end

        return ui.col({ key = "pi-packages-installed-section", w = "full", gap = 8 }, { header, content })
    end

    local function renderDiscoverSection(v: View, busy: boolean): UiNode
        local reg = state.registry
        local results = machine.registryList(state)
        local countLabel = if reg.status ~= "idle" and reg.total > 0
            then `{formatCount(reg.total)} on npm`
            else "keywords:pi-package"

        local header = ui.row({ w = "full", gap = 8, align = "center" }, {
            ui.text("Discover packages", SECTION_TITLE),
            ui.badge({ text = countLabel }),
            ui.spacer(),
            ui.button({
                key = "pi-packages-open-site",
                text = "pi.dev/packages",
                icon = "arrow-up-right",
                variant = "ghost",
                size = "small",
                onPress = v:Handler(function()
                    System:OpenExternal(PI_PACKAGES_URL)
                end),
            }),
        })

        local searchRow = ui.row({ w = "full", gap = 8, align = "center" }, {
            ui.field({
                key = "pi-packages-search-input",
                editor = searchEditor,
                icon = "magnifying-glass",
                clearable = searchEditor:Text() ~= "",
                placeholder = "Search npm Pi packages (e.g. provider, theme, skill)...",
                grow = 1,
                shrink = true,
                minW = 0,
                onSubmit = v:Handler(function(event)
                    dispatch({ type = "search.requested", query = event.text or searchEditor:Text() })
                end),
            }),
            ui.button({
                key = "pi-packages-search-submit",
                text = "Search",
                variant = "neutral",
                loading = reg.status == "loading",
                onPress = v:Handler(function()
                    dispatch({ type = "search.requested", query = searchEditor:Text() })
                end),
            }),
        })

        local listNode: UiNode
        if reg.status == "loading" and #results == 0 then
            listNode = ui.row({
                key = "pi-packages-discover-loading",
                w = "full",
                gap = 8,
                pad = 16,
                radius = 6,
                fill = "surface-1",
                border = "border-weak",
                align = "center",
            }, {
                ui.loader({ size = 16 }),
                ui.text("Searching npm for Pi packages...", ROW_BODY),
            })
        elseif reg.status == "error" and #results == 0 then
            listNode = ui.col({
                key = "pi-packages-discover-error",
                w = "full",
                gap = 8,
                pad = 16,
                radius = 6,
                fill = "surface-1",
                border = "border-weak",
            }, {
                ui.text(reg.message, DANGER_TEXT),
                ui.row({ gap = 8 }, {
                    ui.button({
                        key = "pi-packages-discover-retry",
                        text = "Retry",
                        variant = "neutral",
                        size = "small",
                        onPress = v:Handler(function()
                            dispatch({ type = "search.requested", query = searchEditor:Text() })
                        end),
                    }),
                }),
            })
        elseif #results == 0 then
            listNode = ui.col({
                key = "pi-packages-discover-empty",
                w = "full",
                gap = 4,
                pad = 16,
                radius = 6,
                fill = "surface-1",
                border = "border-weak",
            }, {
                ui.text("No matching Pi packages found.", ROW_TITLE),
                ui.text("Try a broader search term or browse pi.dev/packages.", ROW_BODY),
            })
        else
            local rows: { UiNode } = {}
            for idx, pkg in results do
                local installed = machine.isInstalled(state, pkg)
                local source = pkg.source
                local installingThis = (state.op.status == "submitting" or state.op.status == "running")
                    and state.op.action == "install"
                    and state.op.source == source
                local titleParts: { UiNode } = {
                    ui.text(pkg.name, ROW_TITLE),
                }
                if pkg.version ~= "" then
                    table.insert(titleParts, ui.badge({ text = `v{pkg.version}` }))
                end
                if pkg.author and pkg.author ~= "" then
                    table.insert(titleParts, ui.text(`by {pkg.author}`, MUTED_SMALL))
                end
                local copyParts: { UiNode } = {
                    ui.row({ gap = 8, align = "center", wrap = true }, titleParts),
                }
                if pkg.description ~= "" then
                    table.insert(copyParts, ui.text(pkg.description, ROW_BODY))
                end
                local actions: { UiNode } = {}
                if pkg.url and pkg.url ~= "" then
                    local pkgUrl = pkg.url
                    table.insert(actions, ui.button({
                        key = `pi-discover-link-{idx}`,
                        icon = "arrow-up-right",
                        label = `Open {pkg.name}`,
                        variant = "ghost",
                        size = "small",
                        onPress = v:Handler(function()
                            System:OpenExternal(pkgUrl)
                        end),
                    }))
                end
                if installed then
                    table.insert(actions, ui.badge({ text = "Installed" }))
                else
                    table.insert(actions, ui.button({
                        key = `pi-discover-install-{idx}`,
                        text = "Install",
                        icon = "plus",
                        variant = "neutral",
                        size = "small",
                        disabled = busy,
                        loading = installingThis,
                        onPress = v:Handler(function()
                            dispatch({ type = "install.requested", source = source })
                        end),
                    }))
                end
                table.insert(rows, ui.row({
                    key = `pi-discover-row-{idx}`,
                    w = "full",
                    py = 14,
                    gap = 12,
                    align = "center",
                }, {
                    ui.col({ grow = 1, shrink = true, minW = 0, gap = 4 }, copyParts),
                    ui.row({ gap = 6, align = "center" }, actions),
                }))
            end
            listNode = ui.settingsList({ key = "pi-packages-discover-list", catalog = true }, rows)
        end

        return ui.col({ key = "pi-packages-discover-section", w = "full", gap = 12 }, {
            header,
            searchRow,
            listNode,
        })
    end

    local function renderPage(v: View): UiNode?
        if not opened then
            opened = true
            task.delay(0, function()
                dispatch({ type = "page.opened" })
            end)
        end
        local busy = machine.isBusy(state)
        local sections: { UiNode } = {}
        local banner = renderOpBanner(v)
        if banner then
            table.insert(sections, banner)
        end
        table.insert(sections, renderInstallSection(v, busy))
        table.insert(sections, renderInstalledSection(v, busy))
        table.insert(sections, renderDiscoverSection(v, busy))
        return ui.col({ key = "pi-packages-page", w = "full", gap = 24 }, sections)
    end

    ctx:AddSettingsPage({
        id = "packages",
        icon = "cube",
        title = "Pi packages",
        description = "Install, remove, and browse Pi packages that add providers, extensions, skills, and themes.",
        entries = {
            {
                id = "pi-packages-install-section",
                title = "Install Pi package",
                description = "Install a Pi package from npm, git, or a local path",
                keywords = "pi packages install npm git provider extension skill theme",
            },
            {
                id = "pi-packages-installed-section",
                title = "Installed Pi packages",
                description = "Manage installed Pi packages",
                keywords = "pi packages installed remove list",
            },
            {
                id = "pi-packages-discover-section",
                title = "Discover Pi packages",
                description = "Search npm packages tagged pi-package",
                keywords = "pi packages browse search npm registry pi.dev",
            },
        },
        renderActions = function(v)
            return ui.button({
                key = "pi-packages-header-browse",
                text = "Browse pi.dev/packages",
                icon = "arrow-up-right",
                variant = "neutral",
                size = "small",
                onPress = v:Handler(function()
                    System:OpenExternal(PI_PACKAGES_URL)
                end),
            })
        end,
        render = function(v)
            local memoKey = `{rev:Version()}|{installEditor:Version()}|{searchEditor:Version()}`
            return v:Memo("pi-packages", memoKey, function()
                return renderPage(v)
            end)
        end,
    })

    ctx:AddCommand({
        id = "open",
        title = "Open Pi packages",
        group = "Settings",
        run = function()
            Layout:OpenSettings("packages")
        end,
    })
end)
