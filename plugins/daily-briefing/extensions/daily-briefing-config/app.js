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
    const identity = (value = state) => JSON.stringify([value?.file, value?.version, value?.hash, value?.bindingRevision, value?.selectionRevision]);
    const pending = new Map();
    const pins = new Set();
    let activeTab = "general";
    let view = "fields";
    let saveIdentity = null;
    let saveRequest = 0;
    let listDraft = null;
    const openers = new Map();
    const hasPending = () => pending.size > 0 || Boolean(listDraft);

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
        renderStatus();
        try { await task(); }
        catch (error) {
            clearPreview();
            if ($("save-dialog").open) $("confirm-hint").textContent = error.message;
            message("error", error.message);
        }
        finally { busy = false; document.body.removeAttribute("aria-busy"); renderStatus(); }
    }

    function clearPreview() {
        reviewedHash = null;
        saveIdentity = null;
        $("reviewed").checked = false;
        $("confirm-save").disabled = true;
        $("diff").hidden = true;
    }

    function apply(next) {
        if (state && identity(next) !== identity()) clearPreview();
        state = next;
        renderAll();
    }

    async function recover(error) {
        clearPreview();
        try { apply(await call("GET", "/api/state")); }
        catch { message("error", "Could not refresh state. Unapplied input is retained; no write was retried."); }
        throw error;
    }

    async function mutate(action, extra = {}, expected = revisions()) {
        try {
            return await call("POST", `/api/${action}`, { ...expected, ...extra });
        } catch (error) {
            return recover(error);
        }
    }

    function edit(keys, op, value, pointer) {
        clearPreview();
        return run(async () => {
            const input = pointer && pending.get(pointer);
            if (input && input.identity !== identity()) throw new Error("The shared draft changed. Unapplied input is retained. Copy it before using Discard unapplied input.");
            const result = await mutate("edit", { edits: [{ keys, op, value }] });
            if (pointer && pending.get(pointer) === input) pending.delete(pointer);
            apply(result);
        });
    }

    function remember(field, text) {
        const old = pending.get(field.pointer);
        pending.set(field.pointer, { text, identity: old?.identity ?? identity() });
        clearPreview();
        renderStatus();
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
            area.value = pending.get(field.pointer)?.text ?? JSON.stringify(value, null, 2);
            area.addEventListener("input", () => remember(field, area.value));
            area.addEventListener("change", () => {
                remember(field, area.value);
                let parsed;
                try { parsed = JSON.parse(area.value); }
                catch {
                    message("error", `${field.pointer}: enter a valid JSON object.`);
                    renderStatus();
                    return;
                }
                if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                    message("error", `${field.pointer}: enter a valid JSON object.`);
                    return;
                }
                return edit(field.keys, "set", parsed, field.pointer);
            });
            return area;
        }
        if (field.type === "array") {
            const box = element("div", {},
                element("ul", { class: "tags" }, ...(Array.isArray(value) ? value : []).map(item => element("li", { class: "tag" }, item))));
            const button = element("button", { id, type: "button", disabled, "aria-haspopup": "dialog" }, "Edit list…");
            button.addEventListener("click", () => openItems(field, button));
            box.append(button);
            return box;
        }
        const input = element("input", { id, type: field.type === "integer" ? "number" : "text", disabled, spellcheck: false });
        if (field.type === "integer") { input.step = "1"; input.min = "0"; }
        input.value = pending.get(field.pointer)?.text ?? value ?? "";
        input.addEventListener("input", () => remember(field, input.value));
        input.addEventListener("change", () => {
            remember(field, input.value);
            if (field.type !== "integer") return edit(field.keys, "set", input.value, field.pointer);
            const parsed = Number(input.value);
            if (!input.value.trim() || !Number.isInteger(parsed)) return message("error", `${field.pointer}: enter a whole number.`);
            return edit(field.keys, "set", parsed, field.pointer);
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
        const query = $("search").value.trim().toLowerCase();
        const matches = [...groups].map(([group, fields]) => [group, fields.filter(field =>
            `${field.pointer} ${field.description ?? ""}`.toLowerCase().includes(query))]).filter(([, fields]) => fields.length);
        if (!matches.some(([group]) => group === activeTab)) activeTab = matches[0]?.[0];
        const tabs = matches.map(([group, fields]) => {
            const count = fields.filter(field => errorsFor(field.pointer).length).length;
            const tab = element("button", { id: `tab-${group}`, type: "button", class: "tab", role: "tab",
                "aria-selected": String(group === activeTab), "aria-controls": "tab-panel", tabIndex: group === activeTab ? 0 : -1 },
            `${group.replaceAll("_", " ")} (${fields.length})${count ? ` · ${count} errors` : ""}`);
            tab.addEventListener("click", () => selectTab(group));
            tab.addEventListener("keydown", event => {
                const index = matches.findIndex(([key]) => key === group);
                const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: matches.length - 1 }[event.key];
                if (next === undefined) return;
                event.preventDefault();
                selectTab(matches[(next + matches.length) % matches.length][0]);
            });
            return tab;
        });
        const sets = matches.filter(([group]) => group === activeTab).map(([group, fields]) => element("fieldset", {
            id: "tab-panel", class: "tab-panel", role: "tabpanel", "aria-labelledby": `tab-${group}` },
            element("legend", {}, group),
            ...fields.map((field, index) => {
                const id = `f-${group}-${index}`;
                const toggle = element("input", { type: "checkbox", checked: field.set, disabled: field.readonly || (field.required && field.set),
                    title: field.set ? "Remove this setting so the default applies" : "Set this value explicitly" });
                if (pending.has(field.pointer)) toggle.disabled = true;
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
        const moreItems = element("div", { class: "options-panel tab-more-menu" });
        const more = element("details", { class: "tab-more" }, element("summary", { "aria-label": "More sections" }, "More sections"), moreItems);
        more.addEventListener("keydown", event => menuKeys(more, event));
        const tablist = element("div", { class: "tabs", role: "tablist", "aria-label": "Configuration sections" }, ...tabs);
        form.replaceChildren(element("div", { class: "tab-bar" }, tablist, more), ...sets,
            ...(!matches.length ? [element("p", { class: "muted" }, "No matching fields.")] : []));
        layoutTabs();
    }

    function selectTab(group) {
        activeTab = group;
        renderFields();
        $(`tab-${group}`)?.focus();
    }

    function layoutTabs() {
        const tablist = $("fields").querySelector(".tabs");
        const more = $("fields").querySelector(".tab-more");
        if (!tablist || !more) return;
        const tabs = [...tablist.children];
        tabs.forEach(tab => { tab.hidden = false; });
        more.hidden = true;
        if (tablist.scrollWidth <= tablist.clientWidth + 1) return;
        more.hidden = false;
        const active = tabs.find(tab => tab.getAttribute("aria-selected") === "true");
        let used = active?.offsetWidth ?? 0;
        const hidden = [];
        for (const tab of tabs) {
            if (tab === active) continue;
            if (used + tab.offsetWidth + 4 <= tablist.clientWidth) used += tab.offsetWidth + 4;
            else { tab.hidden = true; hidden.push(tab); }
        }
        more.querySelector(".tab-more-menu").replaceChildren(...hidden.map(tab => {
            const item = element("button", { type: "button" }, tab.textContent);
            item.addEventListener("click", () => selectTab(tab.id.slice(4)));
            return item;
        }));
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
        $("summary").replaceChildren(...[state.exists ? "Existing configuration" : "New configuration",
            state.dirty ? "Unsaved draft" : "Saved snapshot", `${state.errors.length} errors`,
            ...(hasPending() ? ["Unapplied input"] : [])].map(text => element("span", { class: "badge" }, text)));
        $("save").disabled = busy || hasPending() || Boolean(state.parseError) || state.errors.length > 0 || !state.dirty;
        $("confirm-save").disabled = $("save").disabled || !reviewedHash || reviewedHash !== state.hash ||
            saveIdentity !== identity() || !$("reviewed").checked;
        $("reviewed").disabled = busy || hasPending() || saveIdentity !== identity() || state.errors.length > 0;
        $("preview").disabled = busy || Boolean(state.parseError);
        $("reload").disabled = busy;
        $("apply-items").disabled = busy;
        $("add-item").disabled = busy;
        $("item-input").disabled = busy;
        for (const button of $("items-list").querySelectorAll("button")) button.disabled = busy;
        renderActions();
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
            else if (!hasPending()) $("messages").replaceChildren();
        }
        renderUnknown();
        renderStatus();
    }

    let discardArmed = false;
    $("reload").addEventListener("click", () => {
        if ((state?.dirty || hasPending()) && !discardArmed) {
            discardArmed = true;
            $("reload").textContent = "Discard unsaved changes?";
            message("warning", "Click again to discard unsaved changes and reload from disk.");
            return;
        }
        discardArmed = false;
        $("reload").textContent = "Reload from disk";
        clearPreview();
        return run(async () => {
            const result = await mutate("discard");
            pending.clear();
            listDraft = null;
            closeDialog("items-dialog");
            apply(result);
        });
    });
    function renderDiff(target, lines) {
        $(target).replaceChildren(...(lines.length ? lines : [{ kind: "same", text: "No changes." }])
            .map(line => element("span", { class: `diff-${line.kind}` },
                `${line.kind === "add" ? "+ " : line.kind === "remove" ? "- " : "  "}${line.text}\n`)));
    }
    async function preview() {
        clearPreview();
        const result = await mutate("preview");
        apply(result);
        $("diff").hidden = false;
        renderDiff("diff-body", result.diff);
        return result;
    }
    $("preview").addEventListener("click", () => {
        switchView("changes");
        return run(preview);
    });

    function openDialog(id, opener = document.activeElement) {
        const dialog = $(id);
        if (typeof dialog.showModal !== "function") {
            message("error", "This host does not support dialogs. Open the canvas in a host with native dialog support.");
            return false;
        }
        openers.set(id, opener);
        dialog.showModal();
        return true;
    }
    function closeDialog(id) {
        if ($(id).open) $(id).close();
        const opener = openers.get(id);
        if (opener?.isConnected && !opener.disabled) opener.focus();
        else if (opener?.id && $(opener.id) && !$(opener.id).disabled) $(opener.id).focus();
        else ($("save").disabled ? $("search") : $("save")).focus();
    }
    function closeSave() {
        saveRequest++;
        clearPreview();
        closeDialog("save-dialog");
        renderStatus();
    }
    $("save").addEventListener("click", () => {
        if ($("save").disabled || !openDialog("save-dialog")) return;
        const request = ++saveRequest;
        clearPreview();
        $("save-diff").replaceChildren();
        $("issues").replaceChildren();
        $("confirm-hint").textContent = "Reading a fresh preview…";
        $("cancel-save").focus();
        return run(async () => {
            const result = await preview();
            if (request !== saveRequest || !$("save-dialog").open) return;
            saveIdentity = identity();
            renderDiff("save-diff", result.diff);
            $("issues").replaceChildren(...[...result.errors, ...result.warnings].map(text => element("li", {}, text)),
                ...(!result.errors.length && !result.warnings.length ? [element("li", {}, "No issues found.")] : []));
            $("confirm-hint").textContent = "Review the checks and diff, then approve this exact draft. Stored URLs do not prove sync or access.";
            $("reviewed").focus();
        });
    });
    $("reviewed").addEventListener("change", () => {
        reviewedHash = $("reviewed").checked && saveIdentity === identity() && !hasPending() ? state.hash : null;
        renderStatus();
    });
    $("save-form").addEventListener("submit", event => {
        event.preventDefault();
        if ($("confirm-save").disabled || saveIdentity !== identity()) return;
        return run(async () => {
            const saved = await mutate("save", { reviewedHash });
            closeSave();
            apply(saved);
            message("success", saved.backup ? `Saved. Previous file kept as ${saved.backup}.` : "Saved.");
        });
    });
    for (const id of ["cancel-save", "close-save"]) $(id).addEventListener("click", closeSave);
    $("save-dialog").addEventListener("cancel", event => { event.preventDefault(); closeSave(); });

    function openItems(field, opener) {
        if (busy || listDraft) return;
        const validList = Array.isArray(field.value);
        if (!openDialog("items-dialog", opener)) return;
        clearPreview();
        listDraft = { field, items: validList ? [...field.value] : [], identity: identity(), expected: revisions() };
        $("items-title").textContent = `Edit ${field.keys.at(-1).replaceAll("_", " ")}`;
        $("items-path").textContent = field.pointer;
        $("items-repair").hidden = validList;
        $("items-repair").textContent = validList ? "" : "The stored value is not a list. Add replacement items, then Apply to replace it in the draft. Cancel keeps the original value unchanged.";
        $("apply-items").textContent = validList ? "Apply to draft" : "Replace with list in draft";
        $("item-input").value = "";
        $("items-error").textContent = "";
        renderItems();
        renderStatus();
        $("item-input").focus();
    }
    function renderItems() {
        $("items-list").replaceChildren(...listDraft.items.map((text, index) => {
            const remove = element("button", { type: "button", class: "tag", disabled: busy, "aria-label": `Remove item ${index + 1}: ${text}` }, `${text} ×`);
            remove.addEventListener("click", () => {
                if (!listDraft || busy) return;
                listDraft.items.splice(index, 1);
                clearPreview();
                renderItems();
            });
            return element("li", {}, remove);
        }));
    }
    function closeItems() {
        listDraft = null;
        $("item-input").value = "";
        closeDialog("items-dialog");
        renderStatus();
    }
    for (const id of ["cancel-items", "close-items"]) $(id).addEventListener("click", closeItems);
    $("items-dialog").addEventListener("cancel", event => { event.preventDefault(); closeItems(); });
    $("item-input").addEventListener("input", () => { clearPreview(); renderStatus(); });
    $("add-item").addEventListener("click", () => {
        if (busy) return;
        const text = $("item-input").value.trim();
        if (!listDraft || !text) { $("items-error").textContent = "Enter an item first."; return; }
        listDraft.items.push(text);
        $("item-input").value = "";
        $("items-error").textContent = "";
        clearPreview();
        renderItems();
        $("item-input").focus();
    });
    $("items-form").addEventListener("submit", event => {
        event.preventDefault();
        if (!listDraft || busy) return;
        if ($("item-input").value.trim()) { $("items-error").textContent = "Add the new item or clear it before applying."; return; }
        const draft = listDraft;
        return run(async () => {
            try {
                const fresh = await call("GET", "/api/state");
                if (draft !== listDraft) return;
                if (identity(fresh) !== draft.identity) {
                    apply(fresh);
                    throw new Error("The shared draft or DATA binding changed. List input is retained. Copy it, cancel and reopen before applying.");
                }
                const result = await mutate("edit", { edits: [{ keys: draft.field.keys, op: "set", value: draft.items }] }, draft.expected);
                apply(result);
                if (draft === listDraft) closeItems();
            } catch (error) {
                $("items-error").textContent = error.message;
                throw error;
            }
        });
    });

    function switchView(next) {
        view = next;
        $("form-view").hidden = next !== "fields";
        $("changes-view").hidden = next !== "changes";
        $("view-title").textContent = next === "fields" ? "Fields" : "Changes";
        $("views").open = false;
        renderActions();
    }
    const actions = [
        { id: "fields", label: "Fields", run: () => switchView("fields") },
        { id: "changes", label: "Changes", run: () => switchView("changes") },
        { id: "preview", label: "Preview diff", run: () => $("preview").click(), disabled: () => $("preview").disabled },
        { id: "save", label: "Save configuration", run: () => $("save").click(), disabled: () => $("save").disabled },
        { id: "folders", label: "DATA and online folder", run: () => { $("folder-panel").open = true; $("data-directory").focus(); } },
        { id: "reload", label: "Reload from disk", run: () => $("reload").click(), disabled: () => busy },
        { id: "discard-input", label: "Discard unapplied input", run: () => { pending.clear(); clearPreview(); renderAll(); }, disabled: () => busy || !pending.size },
    ];
    function actionButton(action) {
        const button = element("button", { type: "button", disabled: Boolean(action.disabled?.()), "aria-pressed": String(view === action.id) }, action.label);
        button.addEventListener("click", () => {
            if (button.disabled) return;
            $("views").open = false;
            $("options").open = false;
            if ($("command-dialog").open) closeDialog("command-dialog");
            return action.run();
        });
        return button;
    }
    function renderCommands() {
        const query = $("command-search").value.trim().toLowerCase();
        const found = actions.filter(action => action.label.toLowerCase().includes(query));
        $("command-results").replaceChildren(...found.map(actionButton));
        $("command-empty").hidden = found.length > 0;
    }
    function renderActions() {
        $("view-actions").replaceChildren(...actions.slice(0, 2).map(actionButton));
        $("pin-actions").replaceChildren(...actions.filter(action => action.id !== "save").map(action => {
            const button = element("button", { type: "button", "aria-label": `${pins.has(action.id) ? "Unpin" : "Pin"} ${action.label}` }, pins.has(action.id) ? "Unpin" : "Pin");
            button.addEventListener("click", () => { pins.has(action.id) ? pins.delete(action.id) : pins.add(action.id); renderActions(); });
            return element("div", { class: "pin-row" }, element("span", {}, action.label), button);
        }));
        $("pinned").hidden = !pins.size;
        $("pinned").replaceChildren(...actions.filter(action => pins.has(action.id)).map(actionButton));
        renderCommands();
    }
    $("commands").addEventListener("click", () => {
        $("views").open = false;
        $("options").open = false;
        $("command-search").value = "";
        renderCommands();
        if (openDialog("command-dialog")) $("command-search").focus();
    });
    $("command-search").addEventListener("input", renderCommands);
    $("close-commands").addEventListener("click", () => closeDialog("command-dialog"));
    $("command-dialog").addEventListener("cancel", event => { event.preventDefault(); closeDialog("command-dialog"); });
    $("search").addEventListener("input", () => { switchView("fields"); renderFields(); });
    $("fields").addEventListener("submit", event => event.preventDefault());
    function menuKeys(container, event) {
        const buttons = [...container.querySelectorAll("button, summary")].filter(button => {
            if (button.disabled || button.tabIndex < 0) return false;
            if (button.tagName === "SUMMARY" && button.parentElement === container) return false;
            for (let node = button; node && node !== container; node = node.parentElement) {
                if (node.hidden) return false;
                // Nested disclosures own their buttons; only their summary belongs to this menu.
                if (node.tagName === "DETAILS" && button !== node.querySelector("summary")) return false;
            }
            return true;
        });
        if (!buttons.length) return;
        const index = buttons.indexOf(document.activeElement);
        const next = { ArrowDown: index + 1, ArrowUp: index < 0 ? buttons.length - 1 : index - 1, Home: 0, End: buttons.length - 1 }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        if (container.tagName === "DETAILS") container.open = true;
        buttons[(next + buttons.length) % buttons.length].focus();
    }
    for (const id of ["views", "options"]) $(id).addEventListener("keydown", event => menuKeys($(id), event));
    $("pin-settings").addEventListener("keydown", event => {
        if (event.target === $("pin-settings").querySelector("summary") && event.key !== "ArrowDown") return;
        menuKeys($("pin-settings"), event);
    });
    $("command-dialog").addEventListener("keydown", event => {
        if (event.target === $("command-search") && ["Home", "End"].includes(event.key)) return;
        menuKeys($("command-results"), event);
    });
    document.addEventListener("keydown", event => {
        if (event.key !== "Escape") return;
        const pinSettings = $("pin-settings");
        if (pinSettings.open && pinSettings.contains(event.target)) {
            pinSettings.open = false;
            pinSettings.querySelector("summary").focus();
            event.preventDefault();
            return;
        }
        for (const id of ["views", "options"]) if ($(id).open) {
            $(id).open = false; $(id).querySelector("summary").focus(); event.preventDefault();
        }
        const more = $("fields").querySelector(".tab-more");
        if (more?.open) { more.open = false; more.querySelector("summary").focus(); event.preventDefault(); }
    });
    document.addEventListener("click", event => {
        for (const id of ["views", "options"]) if (!$(id).contains(event.target)) $(id).open = false;
    });
    if (typeof ResizeObserver === "function") {
        new ResizeObserver(layoutTabs).observe($("fields"));
    } else {
        window.addEventListener("resize", layoutTabs);
        $("save-hint").textContent += " Automatic resize observation is unavailable; sections remain available in More sections.";
    }
    window.addEventListener("beforeunload", event => {
        if (state?.dirty || hasPending()) { event.preventDefault(); event.returnValue = ""; }
    });

    async function folderAction(action, extra = {}) {
        clearPreview();
        if (hasPending() && action !== "cancel") throw new Error("Apply or explicitly discard unapplied input before changing folder selections.");
        try {
            const result = await call("POST", `/api/folders/${action}`, { ...revisions(), ...extra });
            apply(result);
            return result;
        } catch (error) {
            return recover(error);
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
