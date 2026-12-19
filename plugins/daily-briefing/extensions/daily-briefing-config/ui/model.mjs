// Session-only UI state. The server remains the authority for revisions,
// metadata handles, validation and writes. Mutations are never retried.
import { catalogSource } from "../shared/catalog-sources.mjs";

// Canvas presets only. The setup example also contains synthetic identities and links.
const operationalDefaults = {
    "/mode": "dry_run",
    "/scan/overlap_hours": 6, "/scan/max_days": 30, "/scan/first_run_days": 14,
    "/scan/max_bodies_per_run": 200, "/scan/calendar_back_days": 7, "/scan/calendar_ahead_days": 14,
    "/decisions/expire_working_days": 10, "/decisions/max_likely_done_per_run": 3, "/decisions/max_new_per_run": 8,
    "/retention/state_items_days": 180, "/retention/runs_days": 14,
    "/teams/mention_sweep": false, "/podcast/enabled": false, "/podcast/speech_approved": false,
    "/delivery/teams/enabled": false,
};

function defaultEdits(fields) {
    const initial = {
        "/timezone": Intl.DateTimeFormat().resolvedOptions().timeZone,
        "/todo/target_list": "Daily Briefing",
        "/teams/engagement_team_pattern": "(?!)",
    };
    const edits = [];
    for (const { pointer, keys, required, type, set } of fields) {
        let value = operationalDefaults[pointer];
        if (value === undefined && required && !set) value = type === "array" ? [] : initial[pointer];
        if (value !== undefined) edits.push({ keys, op: "set", value });
    }
    return edits;
}

export function createModel(fetcher, token) {
    let revision = 0;
    const listeners = new Set();
    const m = {
        state: null, busy: false, pending: new Map(), pins: new Set(), tab: "general",
        view: "fields", search: "", dialog: null, message: "",
        connections: [], connectionHandle: null, connectionName: "", picker: null,
        onlineRoots: [], onlineChildren: new Map(), onlineOpen: new Set(), selected: null, loadingFolder: null,
        folderError: "", list: null, catalog: null, catalogBusy: false, catalogStatus: "",
        catalogConnections: [], catalogConnection: null, catalogConnectionName: "", catalogContext: null,
        catalogClosing: false, catalogError: "", catalogLoading: null, expanded: new Set(), itemText: "", itemsError: "",
        diff: null, diffText: null, saveDiff: [], saveText: null, issues: [], saveIdentity: null, reviewedHash: null, reviewed: false,
        saveHint: "", saveRequest: 0, discardArmed: false, focusId: null,
        subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
        snapshot: () => revision,
        emit() { revision++; listeners.forEach(listener => listener()); },
    };
    const picks = new WeakMap();
    m.pickHandle = item => item && typeof item === "object" ? picks.get(item) : undefined;
    m.itemLabel = item => m.pickHandle(item) ? item.text : typeof item === "string" ? item : JSON.stringify(item);
    m.identity = (value = m.state) => JSON.stringify([value?.file, value?.version, value?.hash, value?.bindingRevision, value?.selectionRevision]);
    m.revisions = () => ({ version: m.state.version, bindingRevision: m.state.bindingRevision, selectionRevision: m.state.selectionRevision });
    m.hasPending = () => m.pending.size > 0 || Boolean(m.list);
    m.draftBlocked = () => !m.state || m.busy || m.hasPending() || Boolean(m.picker || m.state.parseError);
    m.saveDisabled = () => m.draftBlocked() || m.state.errors.length > 0 || !m.state.dirty;
    m.confirmDisabled = () => m.saveDisabled() || !m.reviewed || !m.reviewedHash ||
        m.reviewedHash !== m.state.hash || m.saveIdentity !== m.identity();
    m.call = async (method, route, body) => {
        const response = await fetcher(route, { method,
            headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
            body: body ? JSON.stringify(body) : undefined });
        const data = await response.json().catch(() => ({ message: "Unexpected response." }));
        if (!response.ok) throw new Error(data.message || "Request failed.");
        return data;
    };
    m.clearPreview = () => {
        m.reviewedHash = null; m.reviewed = false; m.saveIdentity = null; m.diff = null;
        m.diffText = null; m.saveText = null;
    };
    m.apply = next => {
        if (m.state && m.identity(next) !== m.identity()) m.clearPreview();
        m.state = next;
        m.message = next.parseError ? `${next.parseError} Repair the file in a text editor, then reload. The canvas will not overwrite it.`
            : next.errors.length ? "Resolve the highlighted validation errors before saving."
                : next.warnings.join("\n");
        m.emit();
    };
    m.recover = async (error, check = () => {}) => {
        m.clearPreview();
        let fresh;
        try { fresh = await m.call("GET", "/api/state"); }
        catch {
            m.message = "Could not refresh state. Unapplied input is retained; no write was retried.";
            m.emit(); throw error;
        }
        check(); m.apply(fresh); throw error;
    };
    m.mutate = async (action, extra = {}, expected = m.revisions()) => {
        try { return await m.call("POST", `/api/${action}`, { ...expected, ...extra }); }
        catch (error) { return m.recover(error); }
    };
    m.run = async task => {
        if (m.busy) return;
        m.busy = true; m.folderError = ""; m.emit();
        try { await task(); }
        catch (error) {
            m.clearPreview(); m.message = error.message;
            if (m.dialog === "save") m.saveHint = error.message;
            if (m.picker) m.folderError = error.message;
        } finally { m.busy = false; m.emit(); }
    };
    m.fieldEdit = (field, value) => {
        const empty = typeof value === "string" ? !value.trim() : Array.isArray(value) ? !value.length
            : value !== null && typeof value === "object" && !Object.keys(value).length;
        return !field.required && empty ? { keys: field.keys, op: "unset" } : { keys: field.keys, op: "set", value };
    };
    m.remember = (field, text, badInput = false) => {
        const old = m.pending.get(field.pointer);
        m.pending.set(field.pointer, { text, badInput, identity: old?.identity ?? m.identity() });
        m.clearPreview(); m.emit();
    };
    m.commit = (field, text, badInput = false) => {
        if (m.busy) return;
        m.remember(field, text, badInput);
        let value = text;
        if ((field.enum || field.type === "boolean") && text !== "") {
            value = (field.type === "boolean" ? [true, false] : field.enum).find(choice => String(choice) === text);
            if (value === undefined) { m.message = `${field.pointer}: choose a listed value.`; m.emit(); return; }
        } else if (field.type === "integer" && (field.required || text.trim() || badInput)) {
            value = Number(text);
            if (badInput || !text.trim() || !Number.isInteger(value)) {
                m.message = `${field.pointer}: enter a whole number.`; m.emit(); return;
            }
        } else if (field.type === "object" && (field.required || text.trim())) {
            try { value = JSON.parse(text); } catch { value = null; }
            if (!value || typeof value !== "object" || Array.isArray(value)) {
                m.message = `${field.pointer}: enter a valid JSON object.`; m.emit(); return;
            }
        }
        return m.run(async () => {
            const input = m.pending.get(field.pointer);
            if (input.identity !== m.identity()) throw new Error("The shared draft changed. Unapplied input is retained. Copy it before using Discard unapplied input.");
            const result = await m.mutate("edit", { edits: [m.fieldEdit(field, value)] });
            if (m.pending.get(field.pointer) === input) m.pending.delete(field.pointer);
            m.apply(result);
        });
    };
    m.preview = async () => {
        m.clearPreview();
        const result = await m.mutate("preview");
        m.apply(result); m.diff = result.diff; m.diffText = result.diffText; m.emit(); return result;
    };
    m.openSave = () => {
        if (m.saveDisabled()) return;
        m.open("save"); const request = ++m.saveRequest;
        m.clearPreview(); m.saveDiff = []; m.issues = []; m.saveHint = "Reading a fresh preview…";
        return m.run(async () => {
            const result = await m.preview();
            if (request !== m.saveRequest || m.dialog !== "save") return;
            m.saveIdentity = m.identity(); m.saveDiff = result.diff;
            m.saveText = result.diffText;
            m.issues = [...result.errors, ...result.warnings];
            m.saveHint = "Review the checks and diff, then approve this exact draft. Stored URLs do not prove sync or access.";
            m.focusId = "reviewed";
        });
    };
    m.approve = checked => {
        m.reviewed = checked;
        m.reviewedHash = checked && m.saveIdentity === m.identity() && !m.hasPending() ? m.state.hash : null;
        m.emit();
    };
    m.save = () => {
        if (m.confirmDisabled()) return;
        return m.run(async () => {
            const saved = await m.mutate("save", { reviewedHash: m.reviewedHash });
            m.closeSave(); m.apply(saved);
            m.message = [saved.backup ? `Saved. Previous file kept as ${saved.backup}.` : "Saved.", ...saved.warnings].join("\n");
        });
    };
    m.open = name => { m.dialog = name; m.emit(); };
    m.close = () => { m.dialog = null; m.emit(); };
    m.closeSave = () => { m.saveRequest++; m.clearPreview(); m.close(); };
    m.openDefaults = () => {
        if (m.draftBlocked()) return;
        m.defaultsRevision = m.revisions();
        // An untouched new file is already marked dirty.
        if (m.state.exists || m.state.fields.some(field => field.set)) return m.open("defaults");
        return m.applyDefaults();
    };
    m.applyDefaults = () => {
        if (m.draftBlocked()) return;
        m.close();
        return m.run(async () => {
            const next = await m.mutate("edit", { edits: defaultEdits(m.state.fields) }, m.defaultsRevision);
            m.discardArmed = false;
            m.view = "fields"; m.tab = "general"; m.search = "";
            m.apply(next);
            if (next.errors.length === 1 && next.errors[0].startsWith("/microsoft_tenant_id:")) {
                m.message = "Choose or enter your Microsoft tenant ID before saving.";
                m.focusId = "field-microsoft_tenant_id";
            } else if (!m.message) m.message = "Defaults applied to the draft. Review the settings before saving.";
        });
    };
    m.reload = () => {
        if ((m.state.dirty || m.hasPending()) && !m.discardArmed) {
            m.discardArmed = true; m.message = "Click again to discard unsaved changes and reload from disk."; m.emit(); return;
        }
        m.discardArmed = false; m.clearPreview();
        return m.run(async () => {
            const result = await m.mutate("discard");
            m.pending.clear(); if (m.list) m.closeItems(false); m.apply(result);
        });
    };
    m.openItems = (field, { variant, browse = false, openerId = `field-${field.keys.join("-")}` } = {}) => {
        if (m.busy || m.list) return;
        m.clearPreview();
        const source = catalogSource(field.keys, variant);
        m.list = { field, source, openerId,
            items: source?.single ? field.set ? [field.value] : [] : Array.isArray(field.value) ? [...field.value] : [],
            identity: m.identity(), expected: m.revisions() };
        m.catalog = null; m.catalogBusy = false; m.expanded.clear(); m.catalogConnections = [];
        m.catalogContext = {}; m.catalogClosing = false; m.catalogError = ""; m.catalogLoading = null;
        m.catalogConnection = null; m.catalogConnectionName = "";
        m.catalogStatus = "Choose a connection to read selection metadata. Existing values stay independent of metadata.";
        m.itemText = ""; m.itemsError = ""; m.open("items"); m.focusId = "item-input"; m.emit();
        if (browse && source) return m.openCatalogConnections();
    };
    m.closeItems = (cancel = true) => {
        if (m.catalogClosing) return;
        const old = m.catalog, expected = m.list?.expected, openerId = m.list?.openerId;
        m.list = null; m.catalog = null; m.catalogBusy = false; m.expanded.clear();
        m.catalogContext = null; m.catalogConnections = []; m.catalogConnection = null;
        m.itemText = ""; m.close(); m.focusId = openerId; m.emit();
        if (old && cancel) void m.call("POST", "/api/mailbox/cancel", { ...expected, generation: old.generation })
            .catch(() => { m.message = "List input was cancelled. Could not confirm catalog cancellation; no input was applied. A pending lookup keeps its lease until it settles."; m.emit(); });
    };
    m.addItem = () => {
        if (m.busy || m.catalogBusy || !m.list || m.list.source?.metadataOnly) return;
        const text = m.itemText.trim();
        if (!text) { m.itemsError = "Enter an item first."; m.emit(); return; }
        if (m.list.source?.single) m.list.items = [text]; else m.list.items.push(text);
        m.itemText = ""; m.itemsError = ""; m.clearPreview(); m.focusId = "item-input"; m.emit();
    };
    m.removeItem = index => { if (!m.busy && !m.catalogBusy && m.list) { m.list.items.splice(index, 1); m.clearPreview(); m.emit(); } };
    m.applyItems = () => {
        if (!m.list || m.busy || m.catalogBusy) return;
        if (m.itemText.trim()) { m.itemsError = "Add the new item or clear it before applying."; m.emit(); return; }
        if (m.list.source?.single && (m.list.items.length !== 1 ||
            (m.list.source.metadataOnly && !m.pickHandle(m.list.items[0])))) {
            m.itemsError = "Choose one item before saving to the draft."; m.emit(); return;
        }
        const draft = m.list;
        return m.run(async () => {
            try {
                const fresh = await m.call("GET", "/api/state");
                if (draft !== m.list) return;
                if (m.identity(fresh) !== draft.identity) {
                    m.apply(fresh); throw new Error("The shared draft or DATA binding changed. List input is retained. Copy it, cancel and reopen before applying.");
                }
                const selected = draft.items.flatMap((item, index) => m.pickHandle(item) ? [{ index, handle: m.pickHandle(item) }] : []);
                const values = draft.items.map(item => m.pickHandle(item) ? null : item);
                const value = draft.source?.single ? values[0] : values;
                const result = await m.mutate("edit", {
                    edits: [m.fieldEdit(draft.field, value)],
                    ...(m.catalog ? { catalog: { generation: m.catalog.generation, field: draft.source.id, picks: selected } } : {}),
                }, draft.expected);
                m.apply(result); if (draft === m.list) m.closeItems(false);
            } catch (error) { m.itemsError = error.message; throw error; }
        });
    };
    m.catalogAction = async (action, extra = {}) => {
        const draft = m.list, context = m.catalogContext;
        const result = await m.call("POST", `/api/mailbox/${action}`, { ...draft.expected,
            ...(m.catalog ? { generation: m.catalog.generation } : {}), ...extra });
        if (draft !== m.list || context !== m.catalogContext || m.catalogClosing) {
            if (result.generation) void m.call("POST", "/api/mailbox/cancel", { ...draft.expected, generation: result.generation })
                .catch(() => { m.message = "Closed catalog response was ignored. The catalog could not be released; close this panel to discard it."; m.emit(); });
            return null;
        }
        m.catalog = result; return result;
    };
    m.catalogRun = async task => {
        if (!m.list || m.catalogBusy || m.busy || m.catalogClosing) return;
        const draft = m.list, context = m.catalogContext;
        const current = () => draft === m.list && context === m.catalogContext && !m.catalogClosing;
        m.catalogBusy = true; m.catalogError = ""; m.clearPreview();
        m.catalogStatus = "Loading metadata. Cancel remains available."; m.emit();
        try {
            const fresh = await m.call("GET", "/api/state");
            if (!current()) return;
            if (m.identity(fresh) !== draft.identity) throw new Error("The shared draft or DATA binding changed. Input is retained. Cancel and reopen; no lookup was made.");
            await task();
            if (current()) m.catalogStatus = m.catalog?.notice ?? "";
        } catch (error) {
            if (current()) { m.catalogError = `${error.message} Existing input is retained. No automatic retry was made.`; m.catalogStatus = m.catalogError; }
        } finally { if (current()) { m.catalogBusy = false; m.emit(); } }
    };
    m.openCatalogConnections = () => {
        if (!m.list?.source || m.catalogBusy || m.busy || m.catalogClosing) return;
        m.open("catalog-connections"); m.focusId = "catalog-refresh-connections"; m.emit();
        return m.loadMailbox();
    };
    m.cancelCatalogConnections = async () => {
        if (!m.list || m.catalogClosing) return;
        const draft = m.list, old = m.catalog;
        m.catalogClosing = true; m.emit();
        try {
            if (old) await m.call("POST", "/api/mailbox/cancel", { ...draft.expected, generation: old.generation });
            if (draft !== m.list) return;
            m.catalogContext = {}; m.catalog = null; m.catalogBusy = false; m.catalogConnection = null;
            m.catalogConnections = []; m.catalogClosing = false; m.catalogError = "";
            if (draft.source.metadataOnly) m.closeItems(false);
            else { m.open("items"); m.focusId = "mailbox-load"; }
        } catch (error) {
            m.catalogClosing = false; m.catalogError = `${error.message} Cancellation was not confirmed. No retry was made.`;
        }
        m.emit();
    };
    m.loadMailbox = () => m.catalogRun(async () => {
        m.catalogConnections = []; m.emit();
        if (!m.catalog && !await m.catalogAction("open", { field: m.list.source.id })) return;
        const result = await m.catalogAction("connections");
        if (result) m.catalogConnections = result.connections;
    });
    m.connectMailbox = handle => m.catalogRun(async () => {
        m.catalogConnection = handle;
        m.catalogConnectionName = m.catalogConnections.find(connection => connection.handle === handle)?.name ?? "";
        m.expanded.clear(); m.catalogLoading = null;
        if (m.catalog) m.catalog = { ...m.catalog, root: null, collections: [] };
        m.open("items"); m.focusId = "catalog-refresh-items"; m.emit();
        if (!await m.catalogAction("connect", { handle })) return;
        await m.catalogAction("browse");
    });
    m.refreshMailbox = () => {
        if (!m.list || m.busy || m.catalogBusy || !m.catalogConnection) return;
        m.list.items = m.list.items.filter(item => !m.pickHandle(item));
        return m.connectMailbox(m.catalogConnection);
    };
    m.expandMailbox = (handle, open) => {
        if (!open) { m.expanded.delete(handle); m.emit(); return; }
        if (m.catalogBusy || m.busy) return;
        m.expanded.add(handle); m.emit();
        if (!m.catalog.collections.find(c => c.parent === handle)?.loaded)
            return m.catalogRun(async () => {
                m.catalogLoading = handle; m.emit();
                try { await m.catalogAction("browse", { handle }); }
                finally { m.catalogLoading = null; }
            });
    };
    m.toggleMailbox = item => {
        if (!m.list || item.reason || m.catalogBusy || m.busy) return;
        const index = m.list.items.findIndex(entry => m.pickHandle(entry) === item.handle);
        if (index < 0) {
            const pick = { text: typeof item.value === "string" ? item.value : item.name }; picks.set(pick, item.handle);
            if (m.list.source?.single) m.list.items = [pick]; else m.list.items.push(pick);
        }
        else m.list.items.splice(index, 1);
        m.clearPreview(); m.emit();
    };
    m.useSelfChat = field => m.run(async () => {
        m.apply(await m.mutate("edit", { edits: [{ keys: field.keys, op: "unset" }] }));
    });
    m.folderAction = async (action, extra = {}) => {
        m.clearPreview();
        const online = ["connections", "roots", "children", "select", "confirm", "refresh"].includes(action);
        const picker = online ? m.picker : null;
        if (online && (!picker || picker.closing)) throw new Error("Open the online folder picker before choosing a connection or folder.");
        if (m.hasPending() && !["cancel", "cancel-online"].includes(action)) throw new Error("Apply or explicitly discard unapplied input before changing folder selections.");
        const check = () => {
            if (picker && (picker !== m.picker || picker.closing))
                throw new Error("The folder picker was closed or cancelled. Its outdated metadata response was ignored.");
        };
        try {
            const result = await m.call("POST", `/api/folders/${action}`, { ...m.revisions(), ...extra });
            check(); m.apply(result); return result;
        } catch (error) { check(); return m.recover(error, check); }
    };
    m.clearBrowser = () => {
        m.onlineRoots = []; m.onlineChildren.clear(); m.onlineOpen.clear(); m.selected = null; m.loadingFolder = null;
    };
    m.openFolders = () => {
        if (m.busy || m.hasPending() || m.state.parseError || m.picker) return;
        m.picker = { closing: false }; m.clearPreview(); m.clearBrowser();
        m.connectionHandle = null; m.connections = []; m.folderError = ""; m.open("folder"); m.focusId = "find-connections"; m.emit();
        return m.findConnections();
    };
    m.finishFolders = () => {
        m.picker = null; m.connectionHandle = null; m.clearBrowser(); m.connections = [];
        m.close(); m.focusId = "choose-online-folder";
    };
    m.cancelFolders = async () => {
        const picker = m.picker;
        if (!picker || picker.closing) return;
        picker.closing = true; m.emit();
        try { await m.folderAction("cancel-online"); m.finishFolders(); }
        catch (error) { picker.closing = false; m.folderError = error.message; m.message = error.message; }
        m.emit();
    };
    m.findConnections = () => m.run(async () => {
        m.clearBrowser(); m.connectionHandle = null; m.connectionName = ""; m.connections = []; m.emit();
        const result = await m.folderAction("connections"); m.connections = result.connections;
    });
    m.connectOnline = handle => m.run(async () => {
        m.clearBrowser();
        m.connectionHandle = handle;
        m.connectionName = m.connections.find(connection => connection.handle === handle)?.name ?? "";
        m.open("folder-tree"); m.focusId = "refresh-folder"; m.emit();
        const result = await m.folderAction("roots", { handle });
        m.onlineRoots = result.folders;
    });
    m.expandOnline = (handle, open) => {
        if (!open) { m.onlineOpen.delete(handle); m.emit(); return; }
        if (m.busy) return;
        m.onlineOpen.add(handle); m.emit();
        if (!m.onlineChildren.has(handle)) return m.run(async () => {
            m.loadingFolder = handle; m.emit();
            try {
                const result = await m.folderAction("children", { handle });
                m.onlineChildren.set(handle, result);
            } finally { m.loadingFolder = null; }
        });
    };
    m.selectOnline = handle => m.run(async () => {
        const result = await m.folderAction("select", { handle });
        m.selected = { ...result.selected, handle };
    });
    m.confirmPair = () => {
        if (!m.selected || m.picker?.closing) return;
        return m.run(async () => { await m.folderAction("confirm", { correspond: true }); m.finishFolders(); });
    };
    m.refreshFolder = () => m.connectOnline(m.connectionHandle);
    m.localLinks = () => m.run(async () => { await m.folderAction("local-links"); m.clearBrowser(); });
    // Tenant lookup is metadata only; a ticket drops responses from superseded loads.
    m.tenant = { ticket: 0, list: null, loading: false, error: "", notice: "", selected: "" };
    m.loadTenants = async current => {
        const t = m.tenant, ticket = ++t.ticket;
        Object.assign(t, { loading: true, error: "", notice: "", list: null, selected: "" }); m.emit();
        try {
            const result = await m.call("POST", "/api/tenants/list", m.revisions());
            if (ticket !== t.ticket) return;
            t.list = result.tenants;
            t.notice = result.skipped ? `${result.skipped} connection(s) returned no tenant metadata.` : "";
            if (result.tenants.some(tenant => tenant.id === current)) t.selected = current;
        } catch (error) {
            if (ticket === t.ticket) t.error = `${error.message} No automatic retry was made.`;
        } finally { if (ticket === t.ticket) { t.loading = false; m.emit(); } }
    };
    m.selectTenant = id => { m.tenant.selected = id; m.emit(); };
    m.closeTenants = () => {
        if (m.tenant.loading) m.call("POST", "/api/tenants/cancel", m.revisions()).catch(() => {});
        m.tenant.ticket++; m.tenant.loading = false; m.close();
    };
    m.start = () => m.run(async () => {
        m.apply(await m.call("GET", "/api/state"));
    });
    return m;
}
