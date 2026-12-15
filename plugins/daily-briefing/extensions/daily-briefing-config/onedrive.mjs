// Read-only owning-session SDK boundary. No local paths enter this module.
// Contracts: SDK generated/rpc.d.ts (experimental mcp); Microsoft Learn
// work-iq/mcp/tool-reference (fetch.results[].{statusCode,data}).
import { randomUUID } from "node:crypto";
import { ConfigError } from "./config-io.mjs";

const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const fail = (code, message) => { throw new ConfigError(code, message, 422); };
const id = (v) => typeof v === "string" && v.trim().length > 0 && v.length <= 2048;
const select = "$select=id,name,folder,parentReference,webUrl";

export function httpsUrl(value) {
    if (typeof value !== "string" || !/^https:\/\/[^/?#\\\s]+/i.test(value) || /[\s\\]/.test(value)) return false;
    try {
        const url = new URL(value);
        return url.protocol === "https:" && Boolean(url.hostname) && !url.username && !url.password &&
            !value.split("/")[2].includes("@");
    } catch { return false; }
}

function payload(result) {
    if (!object(result) || result.isError) fail("metadata_failed", "Metadata lookup failed or permission was denied.");
    if (object(result.structuredContent)) return result.structuredContent;
    // Standard MCP TextContent JSON encoding, not model text extraction.
    if (Array.isArray(result.content) && result.content.length === 1 && result.content[0]?.type === "text") {
        try { return JSON.parse(result.content[0].text); } catch { /* fail closed below */ }
    }
    fail("metadata_malformed", "Unsupported metadata response envelope.");
}

function folder(item, drive, expected) {
    if (!object(item) || !id(item.id) || typeof item.name !== "string" ||
        !object(item.folder) || !object(item.parentReference) ||
        item.parentReference.driveId !== drive || (expected && item.id !== expected) || !httpsUrl(item.webUrl))
        fail("metadata_malformed", "Expected a matching OneDrive folder with a canonical HTTPS URL.");
    return { drive_id: drive, item_id: item.id, name: item.name, webUrl: item.webUrl };
}

// Only fixed tool names and fixed metadata paths can cross this boundary.
export function createOneDrive(session) {
    const connections = new Map();
    const folders = new Map();
    let selected;
    let currentConnection;
    const mcp = () => {
        const api = session?.rpc?.mcp;
        if (!api || !["listConfigured", "listTools", "callTool"].every((key) => typeof api[key] === "function"))
            fail("sdk_unavailable", "This host does not support the experimental session MCP metadata API.");
        return api;
    };
    async function invoke(connection, toolName, args, check) {
        check();
        let response;
        try { response = await mcp().callTool({ serverName: connection.name, toolName, arguments: args }); }
        catch { fail("metadata_failed", "Metadata lookup failed or permission was denied. Check this host's connection."); }
        check();
        return payload(response);
    }
    async function fetchMetadata(connection, entity, check) {
        const response = await invoke(connection, "fetch", { entityUrls: [entity] }, check);
        if (!object(response) || !Array.isArray(response.results) || response.results.length !== 1)
            fail("metadata_malformed", "Unsupported fetch result envelope.");
        const result = response.results[0];
        if (!object(result) || result.statusCode !== 200 || !object(result.data))
            fail("metadata_failed", "Metadata was not returned successfully. Check permission and connection.");
        return result.data;
    }
    const itemPath = (drive, item) => `/drives/${encodeURIComponent(drive)}/items/${encodeURIComponent(item)}`;
    function connection(handle) {
        const found = connections.get(handle);
        if (!found) fail("connection_unavailable", "Select an existing connected Microsoft 365 / WorkIQ connection.");
        return found;
    }
    function remember(value) {
        const handle = randomUUID();
        folders.set(handle, value);
        return { handle, name: value.name };
    }
    async function verifyConnection(conn, check) {
        check();
        let tools;
        try { tools = await mcp().listTools({ serverName: conn.name }); }
        catch { fail("connection_unavailable", "The selected connection is unavailable or permission was denied."); }
        check();
        if (!Array.isArray(tools?.tools) || tools.tools.some((t) => !object(t) || typeof t.name !== "string"))
            fail("metadata_malformed", "Unsupported connected tool response.");
        const fetch = tools.tools.find((t) => t.name === "fetch");
        const discovery = tools.tools.find((t) => t.name === "search_paths");
        if (fetch?.inputSchema?.properties?.entityUrls?.type !== "array" ||
            fetch.inputSchema.properties.entityUrls.items?.type !== "string" ||
            !Array.isArray(fetch.inputSchema.required) || !fetch.inputSchema.required.includes("entityUrls") ||
            discovery?.inputSchema?.properties?.query?.type !== "string")
            fail("metadata_unavailable", "The selected connection does not expose supported WorkIQ metadata tools.");
        const required = ["/me/drive", "/drives/{drive-id}/root", "/drives/{drive-id}/items/{driveItem-id}", "/drives/{drive-id}/items/{driveItem-id}/children"];
        const paths = [];
        for (const query of required) {
            const result = await invoke(conn, "search_paths", { query }, check);
            if (!Array.isArray(result?.paths) || result.paths.some((entry) => !object(entry) || typeof entry.path !== "string" || !Array.isArray(entry.operations)))
                fail("metadata_unavailable", "The selected connection does not support the required read-only folder paths.");
            paths.push(...result.paths);
        }
        if (!required.every((p) => paths.some((entry) =>
            entry.path === p && Array.isArray(entry.operations) && entry.operations.includes("fetch"))))
            fail("metadata_unavailable", "The selected connection does not support the required read-only folder paths.");
    }
    return {
        reset() { connections.clear(); folders.clear(); selected = undefined; currentConnection = undefined; },
        async connections(check) {
            check();
            let configured;
            try { configured = await mcp().listConfigured(); }
            catch (error) {
                if (error instanceof ConfigError) throw error;
                fail("connection_unavailable", "Configured connections are unavailable on this host.");
            }
            check();
            if (!Array.isArray(configured?.servers) || configured.servers.some((s) => !object(s) || typeof s.name !== "string" || typeof s.enabled !== "boolean"))
                fail("metadata_malformed", "Unsupported configured connection response.");
            connections.clear();
            // Do not probe arbitrary servers. Configuration identity is the initial
            // candidate filter; the explicitly selected connection's schemas prove capability.
            const candidates = configured.servers.filter((s) => s.enabled && s.live?.status === "connected" &&
                /work\s*iq|microsoft\s*365/i.test(`${s.name} ${s.displayName ?? ""} ${s.sourcePlugin ?? ""}`));
            const result = candidates.map((s) => {
                const handle = randomUUID();
                connections.set(handle, s);
                return { handle, name: s.displayName && s.displayName !== s.name ? `${s.displayName} (${s.name})` : s.name };
            });
            if (!result.length) fail("connection_unavailable", "No connected Microsoft 365 / WorkIQ connection exists on this host.");
            return { connections: result };
        },
        async roots(handle, check) {
            const conn = connection(handle);
            await verifyConnection(conn, check);
            const drive = await fetchMetadata(conn, "/me/drive?$select=id,name,webUrl", check);
            if (!id(drive.id)) fail("metadata_malformed", "OneDrive drive identity is missing.");
            const root = folder(await fetchMetadata(conn, `/drives/${encodeURIComponent(drive.id)}/root?${select}`, check), drive.id);
            check();
            folders.clear();
            selected = undefined;
            currentConnection = conn;
            return { folders: [remember(root)], incomplete: false };
        },
        async children(handle, check) {
            const parent = folders.get(handle);
            if (!parent || !currentConnection) fail("selection_invalid", "Choose a folder from the current browser.");
            const data = await fetchMetadata(currentConnection, `${itemPath(parent.drive_id, parent.item_id)}/children?${select}&$top=50`, check);
            if (!Array.isArray(data.value) || data.value.length > 50 ||
                (data["@odata.nextLink"] != null && (typeof data["@odata.nextLink"] !== "string" || !data["@odata.nextLink"])))
                fail("metadata_malformed", "Unsupported folder collection response.");
            const values = data.value.filter((v) => {
                if (!object(v) || !id(v.id)) fail("metadata_malformed", "Invalid folder collection item.");
                return v.folder != null;
            }).map((v) => {
                if (v.parentReference?.id !== undefined && v.parentReference.id !== parent.item_id)
                    fail("metadata_malformed", "Folder parent identity does not match the requested folder.");
                return folder(v, parent.drive_id);
            });
            check();
            // WorkIQ blocks $skip/$skiptoken. Never follow or expose nextLink.
            return { folders: values.map(remember), incomplete: Boolean(data["@odata.nextLink"]),
                notice: data["@odata.nextLink"] ? "Incomplete list: this connection cannot continue pages. Only the first 50 items are shown." : "" };
        },
        select(handle) {
            selected = folders.get(handle);
            if (!selected) fail("selection_invalid", "Choose a folder from the current browser.");
            return { selected: { name: selected.name, webUrl: selected.webUrl } };
        },
        async confirm(check) {
            if (!selected || !currentConnection) fail("selection_invalid", "Select an online folder before confirming correspondence.");
            const value = folder(await fetchMetadata(currentConnection, `${itemPath(selected.drive_id, selected.item_id)}?${select}`, check), selected.drive_id, selected.item_id);
            check();
            return value;
        },
        async refresh(handle, binding, check) {
            if (!binding || !id(binding.drive_id) || !id(binding.item_id))
                fail("legacy_url", "Legacy URLs are stored, not verified. Pair an online folder to enable refresh.");
            const conn = connection(handle);
            // Explicit connection selection and schema/path verification also apply on refresh.
            await verifyConnection(conn, check);
            return folder(await fetchMetadata(conn, `${itemPath(binding.drive_id, binding.item_id)}?${select}`, check), binding.drive_id, binding.item_id);
        },
    };
}
