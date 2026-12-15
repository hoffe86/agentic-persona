"use strict";
(() => {
    const token = location.hash.slice(1);
    history.replaceState(null, "", location.pathname);
    const $ = (id) => document.getElementById(id);
    let state = null;
    let reviewedHash = null;
    let busy = false;
    let localHandle;
    let connectionHandle;
    const revisions = () => ({ version: state.version, bindingRevision: state.bindingRevision, selectionRevision: state.selectionRevision });

    async function call(method, route, body) {
        const response = await fetch(route, {
            method,
            headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
            body: body ? JSON.stringify(body) : undefined,
        });
        const data = await response.json().catch(() => ({ message: "Unexpected response." }));
        if (!response.ok) throw new Error(data.message || "Request failed.");
        return data;
    }

    function element(tag, props = {}, ...children) {
        const node = document.createElement(tag);
        for (const [key, value] of Object.entries(props)) {
            if (key === "class") node.className = value;
            else if (key in node) node[key] = value;
            else node.setAttribute(key, value);
        }
        for (const child of children) if (child !== null && child !== undefined) node.append(child);
        return node;
    }

    function message(kind, text) {
        $("messages").replaceChildren(element("p", { class: `message ${kind}` }, text));
    }

    async function run(task) {
        if (busy) return;
        busy = true;
        document.body.setAttribute("aria-busy", "true");
        try { await task(); }
        catch (error) { message("error", error.message); }
        finally { busy = false; document.body.removeAttribute("aria-busy"); renderStatus(); }
    }

    function clearPreview() {
        reviewedHash = null;
        $("diff").hidden = true;
    }

    function apply(next) {
        state = next;
        renderAll();
    }

    async function mutate(action, extra = {}) {
        try {
            return await call("POST", `/api/${action}`, { ...revisions(), ...extra });
        } catch (error) {
            clearPreview();
            apply(await call("GET", "/api/state"));
            throw error;
        }
    }

    function edit(keys, op, value) {
        clearPreview();
        return run(async () => apply(await mutate("edit", { edits: [{ keys, op, value }] })));
    }

    function defaultLabel(field) {
        if (field.required) return "required — not set";
        if (field.hasDefault) return `not set (default ${JSON.stringify(field.default)})`;
        return "not set (feature off or host default)";
    }

    function emptyValue(field) {
        if (field.hasDefault) return field.default;
        if (field.type === "boolean") return false;
        if (field.type === "array") return [];
        if (field.type === "integer") return 0;
        if (field.type === "object") return {};
        return field.enum ? field.enum[0] : "";
    }

    function control(field, id) {
        if (field.readonly) return element("input", { id, type: "text", readOnly: true, value: field.value ?? "", disabled: !field.set });
        const disabled = !field.set;
        const value = field.set ? field.value : emptyValue(field);
        if (field.type === "boolean") {
            const input = element("input", { type: "checkbox", id, checked: value === true, disabled });
            input.addEventListener("change", () => edit(field.keys, "set", input.checked));
            return input;
        }
        if (field.enum) {
            const select = element("select", { id, disabled },
                ...field.enum.map((option) => element("option", { value: option, selected: option === value }, option)));
            select.addEventListener("change", () => edit(field.keys, "set", select.value));
            return select;
        }
        if (field.type === "object") {
            const area = element("textarea", { id, rows: 6, disabled, spellcheck: false });
            area.value = JSON.stringify(value, null, 2);
            area.addEventListener("change", () => {
                clearPreview();
                let parsed;
                try { parsed = JSON.parse(area.value); }
                catch {
                    message("error", `${field.pointer}: enter a valid JSON object.`);
                    renderStatus();
                    return;
                }
                return edit(field.keys, "set", parsed);
            });
            return area;
        }
        if (field.type === "array") {
            const text = Array.isArray(value) ? value.join("\n") : "";
            const area = element("textarea", { id, rows: Math.min(8, Math.max(2, (Array.isArray(value) ? value.length : 0) + 1)), disabled, spellcheck: false });
            area.value = text;
            area.addEventListener("change", () => edit(field.keys, "set",
                area.value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)));
            return area;
        }
        const input = element("input", { id, type: field.type === "integer" ? "number" : "text", disabled, spellcheck: false });
        if (field.type === "integer") { input.step = "1"; input.min = "0"; }
        input.value = value ?? "";
        input.addEventListener("change", () => {
            if (field.type !== "integer") return edit(field.keys, "set", input.value);
            const parsed = Number(input.value);
            if (!Number.isInteger(parsed)) return message("error", `${field.pointer}: enter a whole number.`);
            return edit(field.keys, "set", parsed);
        });
        return input;
    }

    function renderFields() {
        const form = $("fields");
        const groups = new Map();
        for (const field of state.fields) {
            const group = field.keys.length > 1 ? field.keys[0] : "general";
            if (!groups.has(group)) groups.set(group, []);
            groups.get(group).push(field);
        }
        const errorsFor = (pointer) => state.errors.filter((text) => text.startsWith(`${pointer}:`) || text.startsWith(`${pointer}/`));
        const sets = [...groups].map(([group, fields]) => element("fieldset", {},
            element("legend", {}, group),
            ...fields.map((field, index) => {
                const id = `f-${group}-${index}`;
                const toggle = element("input", { type: "checkbox", checked: field.set, disabled: field.readonly || (field.required && field.set),
                    title: field.set ? "Remove this setting so the default applies" : "Set this value explicitly" });
                toggle.setAttribute("aria-label", `Set ${field.pointer}`);
                toggle.addEventListener("change", () =>
                    toggle.checked ? edit(field.keys, "set", emptyValue(field)) : edit(field.keys, "unset"));
                const problems = errorsFor(field.pointer);
                return element("div", { class: `field${problems.length ? " invalid" : ""}` },
                    element("div", { class: "field-head" },
                        toggle,
                        element("label", { htmlFor: id }, element("code", {}, field.keys.join("."))),
                        field.set ? null : element("span", { class: "muted" }, defaultLabel(field))),
                    control(field, id),
                    field.description ? element("p", { class: "muted help" }, field.description) : null,
                    ...problems.map((text) => element("p", { class: "message error" }, text)));
            })));
        form.replaceChildren(...sets);
    }

    function renderUnknown() {
        $("unknown").hidden = state.unknown.length === 0;
        $("unknown-list").replaceChildren(...state.unknown.map((pointer) => element("li", {}, element("code", {}, pointer))));
    }

    function renderStatus() {
        if (!state) return;
        const parts = [state.exists ? "Loaded from disk" : "New file (not yet created)"];
        if (state.dirty) parts.push("unsaved changes");
        if (state.errors.length) parts.push(`${state.errors.length} error(s)`);
        if (state.warnings.length) parts.push(`${state.warnings.length} warning(s)`);
        if (state.backup) parts.push(`last backup ${state.backup}`);
        $("state").textContent = parts.join(" · ");
        $("save").disabled = busy || !reviewedHash || reviewedHash !== state.hash || state.errors.length > 0 || !state.dirty;
        $("preview").disabled = busy || Boolean(state.parseError);
        $("reload").disabled = busy;
    }

    function renderAll() {
        $("file").textContent = state.file;
        $("cloud-status").textContent = state.cloudStatus ?? "";
        if (state.parseError) {
            message("error", `${state.parseError} Repair the file in a text editor, then reload. The canvas will not overwrite it.`);
            $("fields").replaceChildren();
        } else {
            renderFields();
            if (state.errors.length) message("error", "Resolve the highlighted validation errors before saving.");
            else if (state.warnings.length) message("warning", state.warnings.join("\n"));
            else $("messages").replaceChildren();
        }
        renderUnknown();
        renderStatus();
    }

    let discardArmed = false;
    $("reload").addEventListener("click", () => {
        if (state?.dirty && !discardArmed) {
            discardArmed = true;
            $("reload").textContent = "Discard unsaved changes?";
            message("warning", "Click again to discard unsaved changes and reload from disk.");
            return;
        }
        discardArmed = false;
        $("reload").textContent = "Reload from disk";
        clearPreview();
        return run(async () => apply(await mutate("discard")));
    });
    $("preview").addEventListener("click", () => run(async () => {
        const result = await mutate("preview");
        apply(result);
        const lines = result.diff.filter((line) => line.kind !== "same");
        $("diff").hidden = false;
        $("diff-body").replaceChildren(...(lines.length ? result.diff : [{ kind: "same", text: "No changes." }])
            .map((line) => element("span", { class: `diff-${line.kind}` },
                `${line.kind === "add" ? "+ " : line.kind === "remove" ? "- " : "  "}${line.text}\n`)));
        reviewedHash = lines.length ? result.hash : null;
    }));
    $("save").addEventListener("click", () => run(async () => {
        const saved = await mutate("save", { reviewedHash });
        clearPreview();
        apply(saved);
        message("success", saved.backup ? `Saved. Previous file kept as ${saved.backup}.` : "Saved.");
    }));

    async function folderAction(action, extra = {}) {
        clearPreview();
        try {
            const result = await call("POST", `/api/folders/${action}`, { ...revisions(), ...extra });
            apply(result);
            return result;
        } catch (error) {
            apply(await call("GET", "/api/state"));
            throw error;
        }
    }
    function clearBrowser() {
        $("online-folders").replaceChildren();
        $("selected-folder").textContent = "";
        $("correspond").checked = false;
        $("confirm-pair").disabled = true;
    }
    function showFolders(result) {
        $("online-folders").replaceChildren(
            ...result.folders.map((folder) => {
                const browse = element("button", { type: "button" }, "Open");
                const choose = element("button", { type: "button" }, "Select");
                browse.addEventListener("click", () => run(async () => showFolders(await folderAction("children", { handle: folder.handle }))));
                choose.addEventListener("click", () => run(async () => {
                    const selected = await folderAction("select", { handle: folder.handle });
                    $("selected-folder").textContent = `${selected.selected.name} — ${selected.selected.webUrl}`;
                    $("correspond").checked = false;
                    $("confirm-pair").disabled = false;
                }));
                return element("p", {}, element("span", {}, folder.name), " ", browse, " ", choose);
            }), ...(result.incomplete ? [element("p", { class: "message warning" }, result.notice)] : []));
    }
    $("validate-local").addEventListener("click", () => run(async () => {
        const result = await folderAction("validate-local", { directory: $("data-directory").value });
        localHandle = result.local.handle;
        $("local-selection").textContent = `Validated: ${result.local.directory}`;
        $("use-local").disabled = false;
        $("discard-use-local").disabled = false;
    }));
    $("data-directory").addEventListener("input", () => {
        localHandle = null;
        $("use-local").disabled = true;
        $("discard-use-local").disabled = true;
    });
    const useLocal = (dirtyChoice) => run(async () => {
        await folderAction("use-local", { handle: localHandle, dirtyChoice });
        localHandle = null;
        connectionHandle = null;
        clearBrowser();
        $("connections").replaceChildren();
        $("local-selection").textContent = "";
        $("use-local").disabled = true;
        $("discard-use-local").disabled = true;
    });
    $("use-local").addEventListener("click", () => useLocal());
    $("discard-use-local").addEventListener("click", () => useLocal("discard"));
    $("cancel-folders").addEventListener("click", async () => {
        try {
            await folderAction("cancel");
            localHandle = null;
            connectionHandle = null;
            clearBrowser();
            $("connections").replaceChildren();
            $("use-local").disabled = true;
            $("discard-use-local").disabled = true;
            $("local-selection").textContent = "";
        } catch (error) { message("error", error.message); }
    });
    $("find-connections").addEventListener("click", () => run(async () => {
        clearBrowser();
        connectionHandle = null;
        const result = await folderAction("connections");
        $("connections").replaceChildren(...result.connections.map((connection) => {
            const button = element("button", { type: "button" }, connection.name);
            button.addEventListener("click", () => run(async () => {
                clearBrowser();
                const roots = await folderAction("roots", { handle: connection.handle });
                connectionHandle = connection.handle;
                showFolders(roots);
            }));
            return button;
        }));
    }));
    $("confirm-pair").addEventListener("click", () => run(async () => {
        await folderAction("confirm", { correspond: $("correspond").checked === true });
        clearBrowser();
    }));
    $("refresh-folder").addEventListener("click", () => run(async () => {
        await folderAction("refresh", { handle: connectionHandle });
        clearBrowser();
    }));
    $("local-links").addEventListener("click", () => run(async () => {
        await folderAction("local-links");
        clearBrowser();
    }));
    run(async () => {
        apply(await call("GET", "/api/state"));
        $("data-directory").value = state.dataDirectory ?? "";
    });
})();
