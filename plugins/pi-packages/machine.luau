--!strict
-- Explicit state machine for Settings › Pi packages:
-- installed list, serialized install/remove operation, and npm `keywords:pi-package` search.

export type PackageScope = "user" | "project"
export type Action = "install" | "remove"

export type InstalledPackage = {
    source: string,
    scope: PackageScope,
    filtered: boolean,
    installedPath: string?,
}

export type RegistryPackage = {
    name: string,
    source: string,
    version: string,
    description: string,
    author: string?,
    url: string?,
}

export type InstalledState =
    { status: "idle" }
    | { status: "loading", packages: { InstalledPackage } }
    | { status: "ready", packages: { InstalledPackage } }
    | { status: "error", message: string, packages: { InstalledPackage } }

export type OperationState =
    { status: "idle" }
    | { status: "submitting", action: Action, source: string }
    | { status: "running", id: string, action: Action, source: string, lines: { string } }
    | { status: "done", id: string, action: Action, source: string, lines: { string } }
    | { status: "error", id: string?, action: Action, source: string, message: string, lines: { string } }

export type RegistryState =
    { status: "idle", query: string }
    | { status: "loading", query: string, seq: number, total: number, packages: { RegistryPackage } }
    | { status: "ready", query: string, seq: number, total: number, packages: { RegistryPackage } }
    | { status: "error", query: string, seq: number, message: string, total: number, packages: { RegistryPackage } }

export type State = {
    installed: InstalledState,
    op: OperationState,
    registry: RegistryState,
    searchSeq: number,
}

export type Event =
    { type: "page.opened" }
    | { type: "refresh" }
    | { type: "server.connected" }
    | { type: "installed.loaded", packages: { InstalledPackage }, op: OperationState? }
    | { type: "installed.failed", message: string }
    | { type: "install.requested", source: string }
    | { type: "remove.requested", source: string }
    | { type: "op.accepted", op: OperationState }
    | { type: "op.failed", action: Action, source: string, message: string }
    | { type: "op.event", op: OperationState, packages: { InstalledPackage }? }
    | { type: "op.poll" }
    | { type: "op.dismissed" }
    | { type: "search.requested", query: string }
    | { type: "search.loaded", seq: number, total: number, packages: { RegistryPackage } }
    | { type: "search.failed", seq: number, message: string }

export type Effect =
    { type: "fetch-installed" }
    | { type: "fetch-status" }
    | { type: "post-install", source: string }
    | { type: "post-remove", source: string }
    | { type: "search-registry", query: string, seq: number }
    | { type: "schedule-poll" }
    | { type: "cancel-poll" }
    | { type: "clear-install-field" }
    | { type: "toast-success", title: string, description: string? }
    | { type: "toast-error", title: string, description: string? }

local M = {}

function M.create(): State
    return {
        installed = { status = "idle" },
        op = { status = "idle" },
        registry = { status = "idle", query = "" },
        searchSeq = 0,
    }
end

function M.isBusy(state: State): boolean
    return state.op.status == "submitting" or state.op.status == "running"
end

function M.installedList(state: State): { InstalledPackage }
    local inst = state.installed
    if inst.status == "idle" then
        return {}
    end
    return inst.packages
end

function M.registryList(state: State): { RegistryPackage }
    local reg = state.registry
    if reg.status == "idle" then
        return {}
    end
    return reg.packages
end

-- Normalizes an npm package source (`npm:@scope/name@1.2.3` -> `@scope/name`) for installed-badge checks.
function M.npmName(source: string): string?
    if string.sub(source, 1, 4) ~= "npm:" then
        return nil
    end
    local rest = string.sub(source, 5)
    if rest == "" then
        return nil
    end
    if string.sub(rest, 1, 1) == "@" then
        local slash = string.find(rest, "/", 2, true)
        if not slash then
            return rest
        end
        local at = string.find(rest, "@", slash + 1, true)
        return if at then string.sub(rest, 1, at - 1) else rest
    end
    local at = string.find(rest, "@", 1, true)
    return if at then string.sub(rest, 1, at - 1) else rest
end

function M.isInstalled(state: State, registryPkg: RegistryPackage): boolean
    for _, pkg in M.installedList(state) do
        if pkg.source == registryPkg.source then
            return true
        end
        local name = M.npmName(pkg.source)
        if name and name == registryPkg.name then
            return true
        end
    end
    return false
end

local function trim(s: string): string
    return (string.gsub(s, "^%s*(.-)%s*$", "%1"))
end

local function opSameDoneOrError(prev: OperationState, nextOp: OperationState): boolean
    if prev.status ~= nextOp.status then
        return false
    end
    if prev.status == "done" and nextOp.status == "done" then
        return prev.id == nextOp.id
    end
    if prev.status == "error" and nextOp.status == "error" then
        return prev.id == nextOp.id and prev.message == nextOp.message
    end
    return false
end

function M.step(state: State, event: Event): { Effect }
    local effects: { Effect } = {}

    if event.type == "page.opened" then
        if state.installed.status == "idle" then
            state.installed = { status = "loading", packages = {} }
            table.insert(effects, { type = "fetch-installed" })
        end
        if state.registry.status == "idle" then
            state.searchSeq += 1
            local seq = state.searchSeq
            state.registry = { status = "loading", query = "", seq = seq, total = 0, packages = {} }
            table.insert(effects, { type = "search-registry", query = "", seq = seq })
        end
        return effects
    end

    if event.type == "refresh" or event.type == "server.connected" then
        state.installed = { status = "loading", packages = M.installedList(state) }
        table.insert(effects, { type = "fetch-installed" })
        return effects
    end

    if event.type == "installed.loaded" then
        state.installed = { status = "ready", packages = event.packages }
        if event.op and event.op.status == "running" then
            state.op = event.op
            table.insert(effects, { type = "schedule-poll" })
        elseif event.op and state.op.status == "running" and event.op.status ~= "running" then
            state.op = event.op
            table.insert(effects, { type = "cancel-poll" })
        end
        return effects
    end

    if event.type == "installed.failed" then
        state.installed = { status = "error", message = event.message, packages = M.installedList(state) }
        return effects
    end

    if event.type == "install.requested" then
        local source = trim(event.source)
        if source == "" then
            table.insert(effects, {
                type = "toast-error",
                title = "Enter a package source",
                description = "Use npm:name, git:github.com/owner/repo, or a local path.",
            })
            return effects
        end
        if M.isBusy(state) then
            return effects
        end
        state.op = { status = "submitting", action = "install", source = source }
        table.insert(effects, { type = "post-install", source = source })
        return effects
    end

    if event.type == "remove.requested" then
        local source = trim(event.source)
        if source == "" or M.isBusy(state) then
            return effects
        end
        state.op = { status = "submitting", action = "remove", source = source }
        table.insert(effects, { type = "post-remove", source = source })
        return effects
    end

    if event.type == "op.accepted" then
        state.op = event.op
        if event.op.status == "running" then
            table.insert(effects, { type = "schedule-poll" })
        end
        return effects
    end

    if event.type == "op.failed" then
        state.op = {
            status = "error",
            id = nil,
            action = event.action,
            source = event.source,
            message = event.message,
            lines = {},
        }
        table.insert(effects, { type = "cancel-poll" })
        local verb = if event.action == "install" then "Install failed" else "Remove failed"
        table.insert(effects, { type = "toast-error", title = verb, description = event.message })
        return effects
    end

    if event.type == "op.event" then
        local prev = state.op
        local nextOp = event.op
        if event.packages then
            state.installed = { status = "ready", packages = event.packages }
        end
        if nextOp.status == "idle" then
            if prev.status == "running" then
                state.op = nextOp
                table.insert(effects, { type = "cancel-poll" })
            end
            return effects
        end
        local alreadyHandled = opSameDoneOrError(prev, nextOp)
        state.op = nextOp
        if nextOp.status == "running" then
            table.insert(effects, { type = "schedule-poll" })
        elseif nextOp.status == "done" then
            table.insert(effects, { type = "cancel-poll" })
            if not alreadyHandled then
                if nextOp.action == "install" then
                    table.insert(effects, { type = "clear-install-field" })
                    table.insert(effects, { type = "toast-success", title = "Package installed", description = nextOp.source })
                else
                    table.insert(effects, { type = "toast-success", title = "Package removed", description = nextOp.source })
                end
                if not event.packages then
                    table.insert(effects, { type = "fetch-installed" })
                end
            end
        elseif nextOp.status == "error" then
            table.insert(effects, { type = "cancel-poll" })
            if not alreadyHandled then
                local verb = if nextOp.action == "install" then "Install failed" else "Remove failed"
                table.insert(effects, { type = "toast-error", title = verb, description = nextOp.message })
            end
        end
        return effects
    end

    if event.type == "op.poll" then
        if state.op.status == "running" then
            table.insert(effects, { type = "fetch-status" })
        end
        return effects
    end

    if event.type == "op.dismissed" then
        if state.op.status == "done" or state.op.status == "error" then
            state.op = { status = "idle" }
        end
        return effects
    end

    if event.type == "search.requested" then
        local query = trim(event.query)
        state.searchSeq += 1
        local seq = state.searchSeq
        local prevTotal = if state.registry.status == "idle" then 0 else state.registry.total
        state.registry = {
            status = "loading",
            query = query,
            seq = seq,
            total = prevTotal,
            packages = M.registryList(state),
        }
        table.insert(effects, { type = "search-registry", query = query, seq = seq })
        return effects
    end

    if event.type == "search.loaded" then
        if event.seq ~= state.searchSeq then
            return effects
        end
        local query = if state.registry.status == "idle" then "" else state.registry.query
        state.registry = {
            status = "ready",
            query = query,
            seq = event.seq,
            total = event.total,
            packages = event.packages,
        }
        return effects
    end

    if event.type == "search.failed" then
        if event.seq ~= state.searchSeq then
            return effects
        end
        local query = if state.registry.status == "idle" then "" else state.registry.query
        local prevTotal = if state.registry.status == "idle" then 0 else state.registry.total
        state.registry = {
            status = "error",
            query = query,
            seq = event.seq,
            message = event.message,
            total = prevTotal,
            packages = M.registryList(state),
        }
        return effects
    end

    return effects
end

return M
