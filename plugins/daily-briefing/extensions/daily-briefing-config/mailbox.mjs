// Ephemeral, read-only resource catalog. Request paths and continuation URLs
// never come from the canvas. No messages, tasks or rule actions are fetched.
import { randomUUID } from "node:crypto";
import { ConfigError } from "./config-io.mjs";
import { catalogSources } from "./catalog-sources.mjs";

const fields = new Set(Object.keys(catalogSources));
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const id = value => typeof value === "string" && value.length > 0 && value.length <= 2048;
const folderProjection = "id,displayName,parentFolderId,childFolderCount";
const ruleProjection = "id,displayName,isEnabled";
const maxBytes = 1024 * 1024;
const baseKeys = ["version", "bindingRevision", "selectionRevision", "hash", "dataDirectory"];
function bounded(value, fail) {
    if (Buffer.byteLength(JSON.stringify(value), "utf8") > maxBytes)
        fail("catalog_limit", "Mailbox response exceeds 1 MiB. The collection is incomplete; use manual editing.");
    return value;
}
function payload(response, fail) {
    if (!object(response) || response.isError) fail("catalog_failed", "Mailbox lookup failed or permission was denied. Use manual editing.");
    let data = response.structuredContent;
    if (!object(data) && response.content?.length === 1 && response.content[0]?.type === "text") {
        if (typeof response.content[0].text !== "string" || Buffer.byteLength(response.content[0].text, "utf8") > maxBytes)
            fail("catalog_limit", "Mailbox response exceeds 1 MiB. The collection is incomplete; use manual editing.");
        try { data = JSON.parse(response.content[0].text); } catch { fail(); }
    }
    bounded(data ?? null, fail);
    if (!object(data) || !Array.isArray(data.results) || data.results.length !== 1) fail();
    const result = data.results[0];
    if (!object(result) || result.statusCode !== 200 || !object(result.data))
        fail("catalog_failed", "Mailbox lookup did not return metadata. Check the selected connection and permissions; use manual editing.");
    return result.data;
}
function continuation(link, collection, fail) {
    if (typeof link !== "string" || link.length > 8192 || /[\\#\s]/u.test(link)) fail();
    let url;
    try { url = new URL(link, "https://graph.microsoft.com"); } catch { fail(); }
    if (url.origin !== "https://graph.microsoft.com" || url.username || url.password ||
        ![collection.path, `/v1.0${collection.path}`].includes(url.pathname)) fail();
    const params = [...url.searchParams];
    const expected = [...new URLSearchParams(collection.query)];
    if (new Set(params.map(([key]) => key)).size !== params.length ||
        params.some(([key]) => ![...expected.map(([key]) => key), "$skip", "$skiptoken"].includes(key)) ||
        expected.some(([key, value]) => url.searchParams.get(key) !== value)) fail();
    const cursors = params.filter(([key]) => key === "$skip" || key === "$skiptoken");
    if (cursors.length !== 1 || !cursors[0][1] || cursors[0][1].length > 4096 ||
        (cursors[0][0] === "$skip" && !/^\d{1,9}$/u.test(cursors[0][1]))) fail();
    const cursor = new URLSearchParams(cursors).toString();
    if (collection.seen.has(cursor)) fail("catalog_cursor", "Repeated mailbox continuation. The collection is incomplete; use manual editing.");
    return cursor;
}

export function createMailbox(session) {
    let current;
    function fail(code = "catalog_invalid", message = "Mailbox metadata is invalid or unsupported. Use manual editing.") {
        const source = current?.source;
        if (source && !["folders", "rules"].includes(source.kind)) {
            const label = source.metadataOnly ? "Teams" : "Task-list";
            message = message.replace(/\bMailbox\b/gu, label).replace(/\bmailbox\b/gu, label.toLowerCase());
        }
        if (source?.metadataOnly)
            message = message.replace(/Use manual editing\./gu, "Cancel and choose another available connection or destination.")
                .replace(/use manual editing\./gu, "cancel and choose another available connection or destination.");
        throw new ConfigError(code, message, 422);
    }
    function reset() {
        if (current) {
            for (const c of current.collections.values()) {
                c.rows.length = 0;
                c.seen.clear();
                c.parent = undefined; c.next = null; c.path = "";
            }
            current.rows.clear(); current.collections.clear(); current.connections.clear();
            current.root = undefined; current.connection = undefined;
        }
        current = undefined;
    }
    function api() {
        const mcp = session?.rpc?.mcp;
        if (!mcp || !["listConfigured", "listTools", "callTool"].every(key => typeof mcp[key] === "function"))
            fail("sdk_unavailable", "This host does not support session MCP metadata. Use manual editing.");
        return mcp;
    }
    function generation(handle) {
        if (!current || current.handle !== handle) fail("catalog_stale", "Mailbox catalog expired. Retained input was not applied; cancel and reopen.");
        return current;
    }
    function collection(g, parent) {
        const handle = randomUUID();
        const rules = g.field === "priority_rule_names";
        const kind = g.source.kind;
        // joinedTeams has no query options; channels supports $select, not $top.
        // List chats supports $expand and $top, not $select. Never expand
        // lastMessagePreview: members provide labels for untitled 1:1 chats.
        const spec = kind === "task-lists" ? ["/me/todo/lists", "$select=id,displayName&$top=50"] :
            kind === "chats" ? ["/me/chats", "$top=50&$expand=members"] :
            kind === "channels" ? parent ?
                [`/teams/${encodeURIComponent(parent.id)}/channels`, "$select=id,displayName,membershipType"] :
                ["/me/joinedTeams", ""] :
            [rules ? "/me/mailFolders/inbox/messageRules" :
                parent ? `/me/mailFolders/${encodeURIComponent(parent.id)}/childFolders` : "/me/mailFolders",
            `$select=${rules ? ruleProjection : folderProjection}&$top=50`];
        const c = { handle, parent, rows: [], loaded: false, complete: false, seen: new Set(), next: null,
            path: spec[0], query: spec[1] };
        g.collections.set(handle, c);
        return c;
    }
    function reason(g, row) {
        if (g.source.kind === "channels") {
            if (!row.collection.parent) return "Choose a channel inside this team.";
            return row.tenant ? "" : "Team tenant metadata is unavailable. Choose another team or connection.";
        }
        if (g.source.kind === "chats")
            return row.tenant ? "" : "Chat tenant metadata is unavailable. Choose another chat or connection.";
        if (g.source.kind === "task-lists") {
            if (!row.name.trim()) return "Empty task-list name. Use manual editing.";
            if (!row.collection.complete) return "Load all sibling pages before choosing a task list.";
            // These names are configuration hints, not browser account/unique
            // matching proof. The runtime still applies its own exact/casefold
            // rules against the signed-in To Do UI before any task writes.
            const key = name => g.source.single ? name : name.trim().toLowerCase();
            return row.collection.rows.filter(other => key(other.name) === key(row.name)).length === 1 ?
                "" : "Duplicate task-list name is ambiguous. Use manual editing.";
        }
        if (g.field === "excluded_folders") return "";
        if (row.cycle) return "Cyclic ancestry. Use manual editing.";
        let node = row;
        const ancestry = new Set();
        while (node) {
            if (ancestry.has(node.id)) return "Cyclic ancestry. Use manual editing.";
            ancestry.add(node.id);
            if (g.field !== "priority_rule_names" && /[/*?[\]]/u.test(node.name))
                return "A path segment contains / or wildcard characters. Use manual editing.";
            if (g.field !== "priority_rule_names" && !node.name.length) return "Empty name cannot form an exact path. Use manual editing.";
            if (!node.collection.complete) return "Load all sibling pages along this path to prove the name is unique.";
            if (node.collection.rows.filter(other => other.name === node.name && other.enabled !== false).length !== 1)
                return "Duplicate display name is ambiguous. Use manual editing.";
            if ([...g.rows.values()].some(other => other !== node && other.id === node.id))
                return "Ambiguous ancestry. Use manual editing.";
            node = node.collection.parent;
        }
        return "";
    }
    function value(g, row) {
        if (g.source.kind === "task-lists") return row.name;
        if (g.source.kind === "chats") return { type: "chat", chat_id: row.id, display_name: row.name, tenant_id: row.tenant };
        if (g.source.kind === "channels") return row.collection.parent ?
            { type: "channel", team_id: row.collection.parent.id, channel_id: row.id,
                display_name: `${row.collection.parent.name} / ${row.name}`, tenant_id: row.tenant } : null;
        if (g.field === "excluded_folders" || g.field === "priority_rule_names") return row.name;
        const segments = [];
        for (let node = row; node; node = node.collection.parent) segments.unshift(node.name);
        return segments.join("/");
    }
    function view(g) {
        return { generation: g.handle, field: g.field, root: g.root?.handle,
            notice: g.source.kind === "task-lists" ?
                "Metadata names do not verify the To Do browser account or unique runtime matching. Task access and writes remain browser-only." :
                g.source.metadataOnly ? "Selection permits delivery to this destination. Every send requires fresh account, tenant and access checks. No message is sent here." :
                g.field === "excluded_folders" ? "Excluding a display name affects every folder with that exact name." :
                "Only proven unique names can be added. Incomplete or ambiguous paths need manual editing. Metadata is not a transactional snapshot.",
            collections: [...g.collections.values()].map(c => ({
                handle: c.handle, parent: c.parent?.handle, loaded: c.loaded, complete: c.complete,
                more: c.next ? c.nextHandle : null,
                items: c.rows.filter(row => row.enabled !== false).map(row => ({
                    handle: row.handle, name: row.name, value: value(g, row),
                    expandable: row.children > 0 && row.depth < 32 && !row.cycle,
                    reason: reason(g, row),
                    childNotice: row.children > 0 && row.depth >= 32 ? "Hierarchy limit reached (32 levels). Use manual editing." :
                        row.cycle ? "Cyclic ancestry. Use manual editing." : "",
                })),
            })),
        };
    }
    return {
        reset,
        open(field, base) {
            if (!fields.has(field) || !object(base)) fail();
            reset();
            current = { handle: randomUUID(), field, source: catalogSources[field], base: Object.freeze({ ...base }),
                connections: new Map(), collections: new Map(), rows: new Map(), attempts: 0 };
            return view(current);
        },
        assert: generation,
        check(g, base) {
            if (g !== current || !base || baseKeys.some(key => g.base[key] !== base[key]))
                fail("catalog_stale", "Mailbox catalog expired. Retained input was not applied; cancel and reopen.");
        },
        async connections(handle, check) {
            const g = generation(handle);
            check();
            let result;
            try { result = await api().listConfigured(); }
            catch (error) {
                if (error instanceof ConfigError) throw error;
                fail("catalog_failed", "Configured connections are unavailable. Use manual editing.");
            }
            check();
            if (!Array.isArray(result?.servers) || result.servers.length > 200 ||
                result.servers.some(s => !object(s) || typeof s.name !== "string" || typeof s.enabled !== "boolean")) fail();
            g.connections.clear();
            const connections = result.servers.filter(s => s.enabled && s.live?.status === "connected" &&
                /work\s*iq|microsoft\s*365/iu.test(`${s.name} ${s.displayName ?? ""} ${s.sourcePlugin ?? ""}`)).map(s => {
                const handle = randomUUID();
                g.connections.set(handle, s.name);
                return { handle, name: typeof s.displayName === "string" ? s.displayName : s.name };
            });
            if (!connections.length) fail("connection_unavailable", "No connected WorkIQ / Microsoft 365 connection. Use manual editing.");
            return { ...view(g), connections };
        },
        async connect(handle, connectionHandle, check) {
            const g = generation(handle);
            const connection = g.connections.get(connectionHandle);
            if (!connection) fail();
            // Changing connections invalidates all item/continuation handles,
            // even if feature detection or the subsequent root request fails.
            g.rows.clear(); g.collections.clear(); g.root = undefined; g.connection = undefined;
            check();
            let result;
            try { result = await api().listTools({ serverName: connection }); }
            catch { fail("catalog_failed", "Selected connection is unavailable. Use manual editing."); }
            check();
            if (!Array.isArray(result?.tools) || result.tools.some(t => !object(t) || typeof t.name !== "string")) fail();
            const fetch = result.tools.find(t => t.name === "fetch");
            if (fetch?.inputSchema?.properties?.entityUrls?.type !== "array" ||
                fetch.inputSchema.properties.entityUrls.items?.type !== "string" ||
                !Array.isArray(fetch.inputSchema.required) || !fetch.inputSchema.required.includes("entityUrls"))
                fail("metadata_unavailable", "Selected connection does not expose a supported fetch tool. Use manual editing.");
            g.connection = connection;
            g.handle = randomUUID();
            g.root = collection(g);
            return view(g);
        },
        async browse(handle, itemHandle, cursorHandle, check) {
            const g = generation(handle);
            if (!g.connection || !g.root) fail();
            let c = g.root;
            if (itemHandle) {
                const parent = g.rows.get(itemHandle);
                if (!parent || !parent.children || parent.depth >= 32 || parent.cycle) fail();
                c = [...g.collections.values()].find(entry => entry.parent === parent) ?? collection(g, parent);
            }
            if (cursorHandle) {
                c = [...g.collections.values()].find(entry => entry.nextHandle === cursorHandle);
                if (!c || !c.next || (itemHandle && c.parent?.handle !== itemHandle)) fail();
            } else if (c.loaded) return view(g); // cached, including empty branches
            if (g.attempts >= 100 || g.rows.size >= 2000)
                fail("catalog_limit", "Catalog limit reached (100 attempted fetches / 2000 items). Collection is incomplete; use manual editing.");
            g.attempts++;
            check();
            let response;
            try {
                response = await api().callTool({ serverName: g.connection, toolName: "fetch", arguments: {
                    entityUrls: [`${c.path}${c.query || cursorHandle ? "?" : ""}${c.query}${cursorHandle ? `${c.query ? "&" : ""}${c.next}` : ""}`],
                } });
            } catch { fail("catalog_failed", "Mailbox lookup failed or permission was denied. No retry was made; use manual editing."); }
            check();
            const data = payload(response, fail);
            if (!Array.isArray(data.value) || data.value.length > 200) fail("catalog_limit", "Mailbox response is invalid or exceeds 200 items. Collection is incomplete; use manual editing.");
            if (g.rows.size + data.value.length > 2000)
                fail("catalog_limit", "Catalog exceeds 2000 items. Collection is incomplete; use manual editing.");
            const rules = g.field === "priority_rule_names";
            const kind = g.source.kind;
            const batchIds = new Set(c.rows.map(row => row.id));
            const rows = data.value.map(item => {
                if (kind === "chats") {
                    if (!object(item) || !id(item.id) || batchIds.has(item.id) ||
                        !["oneOnOne", "group", "meeting"].includes(item.chatType) ||
                        (item.topic != null && typeof item.topic !== "string") ||
                        !Array.isArray(item.members) || item.members.length > 200 ||
                        item["members@odata.nextLink"] ||
                        item.members.some(member => !object(member) || typeof member.displayName !== "string"))
                        fail("metadata_unavailable", "Chat labels are unavailable or incomplete. Use manual editing.");
                    batchIds.add(item.id);
                    const name = item.topic?.trim() || item.members.map(member => member.displayName.trim()).filter(Boolean).join(", ");
                    if (!name || name.length > 32768) fail();
                    return { handle: randomUUID(), id: item.id, name, collection: c, enabled: true,
                        children: 0, depth: 1, tenant: id(item.tenantId) ? item.tenantId : undefined };
                }
                if (!object(item) || !id(item.id) || typeof item.displayName !== "string" ||
                    item.displayName.length > 32768 || batchIds.has(item.id)) fail();
                batchIds.add(item.id);
                if (kind === "task-lists" || kind === "channels")
                    return { handle: randomUUID(), id: item.id, name: item.displayName, collection: c,
                        enabled: true, children: kind === "channels" && !c.parent ? 1 : 0,
                        depth: c.parent ? 2 : 1, tenant: c.parent?.tenant ?? (id(item.tenantId) ? item.tenantId : undefined) };
                if (rules ? typeof item.isEnabled !== "boolean" :
                    !id(item.parentFolderId) || !Number.isSafeInteger(item.childFolderCount) || item.childFolderCount < 0 ||
                    (c.parent && item.parentFolderId !== c.parent.id)) fail();
                const ancestors = [];
                for (let node = c.parent; node; node = node.collection.parent) ancestors.push(node.id);
                return { handle: randomUUID(), id: item.id, name: item.displayName, collection: c,
                    enabled: rules ? item.isEnabled : true, children: rules ? 0 : item.childFolderCount,
                    depth: (c.parent?.depth ?? 0) + 1, cycle: item.parentFolderId === item.id || ancestors.includes(item.id) };
            });
            const next = data["@odata.nextLink"] == null ? null : continuation(data["@odata.nextLink"], c, fail);
            check(); // invalid batches retain nothing, including cursors
            rows.forEach(row => g.rows.set(row.handle, row));
            c.rows.push(...rows); c.loaded = true; c.complete = !next;
            if (next) c.seen.add(next);
            c.next = next; c.nextHandle = next ? randomUUID() : null;
            return view(g);
        },
        resolve(input) {
            const g = generation(input.catalog?.generation);
            if (input.catalog.field !== g.field || !Array.isArray(input.edits) || input.edits.length !== 1) fail();
            const edit = input.edits[0];
            if (edit?.op !== "set" || JSON.stringify(edit.keys) !== JSON.stringify(g.source.keys) ||
                !(g.source.single ? edit.value === null : Array.isArray(edit.value)) ||
                !Array.isArray(input.catalog.picks) || input.catalog.picks.length > 2000 ||
                (g.source.single && input.catalog.picks.length !== 1)) fail();
            const items = g.source.single ? [null] : [...edit.value];
            const indices = new Set();
            for (const pick of input.catalog.picks) {
                const row = g.rows.get(pick?.handle);
                if (!row || row.enabled === false || reason(g, row) ||
                    !Number.isInteger(pick.index) || pick.index < 0 || pick.index >= items.length ||
                    items[pick.index] !== null || indices.has(pick.index)) fail("catalog_selection", "A mailbox pick is unavailable or ambiguous. Input is retained; use manual editing.");
                indices.add(pick.index);
                items[pick.index] = value(g, row);
            }
            return { keys: g.source.keys, value: g.source.single ? items[0] : items, consume: reset };
        },
    };
}
