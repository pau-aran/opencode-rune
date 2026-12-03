// Explicit state machine for Settings › Pi packages:
// installed list, serialized install/remove operation, and npm `keywords:pi-package` search.
//
// State:
//   installed: { status: "idle" }
//            | { status: "loading" | "ready", packages }
//            | { status: "error", message, packages }
//   op:       { status: "idle" }
//            | { status: "submitting", action, source }
//            | { status: "running" | "done", id, action, source, lines }
//            | { status: "error", id?, action, source, message, lines }
//   registry: { status: "idle", query }
//            | { status: "loading" | "ready", query, seq, total, packages }
//            | { status: "error", query, seq, message, total, packages }
//   searchSeq: number
//
// `step(state, event)` changes `state` and returns the effects for the caller to run.

function create() {
    return {
        installed: { status: "idle" },
        op: { status: "idle" },
        registry: { status: "idle", query: "" },
        searchSeq: 0,
    };
}

function isBusy(state) {
    return state.op.status === "submitting" || state.op.status === "running";
}

function installedList(state) {
    return state.installed.status === "idle" ? [] : state.installed.packages;
}

function registryList(state) {
    return state.registry.status === "idle" ? [] : state.registry.packages;
}

// Normalizes an npm package source (`npm:@scope/name@1.2.3` -> `@scope/name`) for installed-badge checks.
function npmName(source) {
    if (!source.startsWith("npm:")) {
        return null;
    }
    const rest = source.slice(4);
    if (rest === "") {
        return null;
    }
    if (rest.startsWith("@")) {
        const slash = rest.indexOf("/", 1);
        if (slash < 0) {
            return rest;
        }
        const at = rest.indexOf("@", slash + 1);
        return at >= 0 ? rest.slice(0, at) : rest;
    }
    const at = rest.indexOf("@");
    return at >= 0 ? rest.slice(0, at) : rest;
}

function isInstalled(state, registryPkg) {
    for (const pkg of installedList(state)) {
        if (pkg.source === registryPkg.source) {
            return true;
        }
        const name = npmName(pkg.source);
        if (name && name === registryPkg.name) {
            return true;
        }
    }
    return false;
}

function opSameDoneOrError(prev, nextOp) {
    if (prev.status !== nextOp.status) {
        return false;
    }
    if (prev.status === "done") {
        return prev.id === nextOp.id;
    }
    if (prev.status === "error") {
        return prev.id === nextOp.id && prev.message === nextOp.message;
    }
    return false;
}

function failedTitle(action) {
    return action === "install" ? "Install failed" : "Remove failed";
}

function step(state, event) {
    const effects = [];

    if (event.type === "page.opened") {
        if (state.installed.status === "idle") {
            state.installed = { status: "loading", packages: [] };
            effects.push({ type: "fetch-installed" });
        }
        if (state.registry.status === "idle") {
            state.searchSeq += 1;
            const seq = state.searchSeq;
            state.registry = { status: "loading", query: "", seq, total: 0, packages: [] };
            effects.push({ type: "search-registry", query: "", seq });
        }
        return effects;
    }

    if (event.type === "refresh" || event.type === "server.connected") {
        state.installed = { status: "loading", packages: installedList(state) };
        effects.push({ type: "fetch-installed" });
        return effects;
    }

    if (event.type === "installed.loaded") {
        state.installed = { status: "ready", packages: event.packages };
        if (event.op && event.op.status === "running") {
            state.op = event.op;
            effects.push({ type: "schedule-poll" });
        } else if (event.op && state.op.status === "running" && event.op.status !== "running") {
            state.op = event.op;
            effects.push({ type: "cancel-poll" });
        }
        return effects;
    }

    if (event.type === "installed.failed") {
        state.installed = { status: "error", message: event.message, packages: installedList(state) };
        return effects;
    }

    if (event.type === "install.requested") {
        const source = event.source.trim();
        if (source === "") {
            effects.push({
                type: "toast-error",
                title: "Enter a package source",
                description: "Use npm:name, git:github.com/owner/repo, or a local path.",
            });
            return effects;
        }
        if (isBusy(state)) {
            return effects;
        }
        state.op = { status: "submitting", action: "install", source };
        effects.push({ type: "post-install", source });
        return effects;
    }

    if (event.type === "remove.requested") {
        const source = event.source.trim();
        if (source === "" || isBusy(state)) {
            return effects;
        }
        state.op = { status: "submitting", action: "remove", source };
        effects.push({ type: "post-remove", source });
        return effects;
    }

    if (event.type === "op.accepted") {
        state.op = event.op;
        if (event.op.status === "running") {
            effects.push({ type: "schedule-poll" });
        }
        return effects;
    }

    if (event.type === "op.failed") {
        state.op = {
            status: "error",
            id: null,
            action: event.action,
            source: event.source,
            message: event.message,
            lines: [],
        };
        effects.push({ type: "cancel-poll" });
        effects.push({ type: "toast-error", title: failedTitle(event.action), description: event.message });
        return effects;
    }

    if (event.type === "op.event") {
        const prev = state.op;
        const nextOp = event.op;
        if (event.packages) {
            state.installed = { status: "ready", packages: event.packages };
        }
        if (nextOp.status === "idle") {
            if (prev.status === "running") {
                state.op = nextOp;
                effects.push({ type: "cancel-poll" });
            }
            return effects;
        }
        const alreadyHandled = opSameDoneOrError(prev, nextOp);
        state.op = nextOp;
        if (nextOp.status === "running") {
            effects.push({ type: "schedule-poll" });
        } else if (nextOp.status === "done") {
            effects.push({ type: "cancel-poll" });
            if (!alreadyHandled) {
                if (nextOp.action === "install") {
                    effects.push({ type: "clear-install-field" });
                    effects.push({ type: "toast-success", title: "Package installed", description: nextOp.source });
                } else {
                    effects.push({ type: "toast-success", title: "Package removed", description: nextOp.source });
                }
                if (!event.packages) {
                    effects.push({ type: "fetch-installed" });
                }
            }
        } else if (nextOp.status === "error") {
            effects.push({ type: "cancel-poll" });
            if (!alreadyHandled) {
                effects.push({ type: "toast-error", title: failedTitle(nextOp.action), description: nextOp.message });
            }
        }
        return effects;
    }

    if (event.type === "op.poll") {
        if (state.op.status === "running") {
            effects.push({ type: "fetch-status" });
        }
        return effects;
    }

    if (event.type === "op.dismissed") {
        if (state.op.status === "done" || state.op.status === "error") {
            state.op = { status: "idle" };
        }
        return effects;
    }

    if (event.type === "search.requested") {
        const query = event.query.trim();
        state.searchSeq += 1;
        const seq = state.searchSeq;
        const prevTotal = state.registry.status === "idle" ? 0 : state.registry.total;
        state.registry = { status: "loading", query, seq, total: prevTotal, packages: registryList(state) };
        effects.push({ type: "search-registry", query, seq });
        return effects;
    }

    if (event.type === "search.loaded") {
        if (event.seq !== state.searchSeq) {
            return effects;
        }
        const query = state.registry.status === "idle" ? "" : state.registry.query;
        state.registry = { status: "ready", query, seq: event.seq, total: event.total, packages: event.packages };
        return effects;
    }

    if (event.type === "search.failed") {
        if (event.seq !== state.searchSeq) {
            return effects;
        }
        const query = state.registry.status === "idle" ? "" : state.registry.query;
        const prevTotal = state.registry.status === "idle" ? 0 : state.registry.total;
        state.registry = {
            status: "error",
            query,
            seq: event.seq,
            message: event.message,
            total: prevTotal,
            packages: registryList(state),
        };
        return effects;
    }

    return effects;
}

module.exports = { create, isBusy, installedList, registryList, npmName, isInstalled, step };
