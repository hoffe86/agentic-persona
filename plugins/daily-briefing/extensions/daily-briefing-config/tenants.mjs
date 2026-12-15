// Read-only tenant discovery on connections that advertise organization metadata.
import { ConfigError } from "./config-io.mjs";

const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const maxBytes = 1024 * 1024;
const maxConnections = 20;
const organization = "/organization";

const fail = (code, message) => { throw new ConfigError(code, message, 422); };

const isMicrosoftConnection = s => s.enabled && s.live?.status === "connected" &&
    /work\s*iq|microsoft\s*365/iu.test(`${s.name} ${s.displayName ?? ""} ${s.sourcePlugin ?? ""}`);

const hasTenantTools = tools => {
    const schema = name => Array.isArray(tools) ? tools.find(t => object(t) && t.name === name)?.inputSchema : undefined;
    const fetch = schema("fetch");
    return fetch?.properties?.entityUrls?.type === "array" && fetch.properties.entityUrls.items?.type === "string" &&
        Array.isArray(fetch.required) && fetch.required.includes("entityUrls") &&
        schema("search_paths")?.properties?.query?.type === "string";
};

function metadata(response) {
    if (!object(response) || response.isError) return null;
    let data = response.structuredContent;
    if (!object(data) && response.content?.length === 1 && response.content[0]?.type === "text" &&
        typeof response.content[0].text === "string") {
        if (Buffer.byteLength(response.content[0].text, "utf8") > maxBytes) return null;
        try { data = JSON.parse(response.content[0].text); } catch { return null; }
    }
    return object(data) && Buffer.byteLength(JSON.stringify(data), "utf8") <= maxBytes ? data : null;
}

function organizations(data) {
    const result = object(data) && Array.isArray(data.results) && data.results.length === 1 ? data.results[0] : null;
    if (!object(result) || result.statusCode !== 200 || !object(result.data) || !Array.isArray(result.data.value)) return null;
    return result.data.value.slice(0, 10).filter(org => object(org) && typeof org.id === "string" && guid.test(org.id) &&
        typeof org.displayName === "string" && org.displayName.length <= 1024);
}

export async function listTenants(session, check) {
    const mcp = session?.rpc?.mcp;
    if (!mcp || !["listConfigured", "listTools", "callTool"].every(key => typeof mcp[key] === "function"))
        fail("sdk_unavailable", "This host does not support session MCP metadata. Enter the tenant ID manually.");
    check();
    let configured;
    try { configured = await mcp.listConfigured(); }
    catch { fail("catalog_failed", "Configured connections are unavailable. Enter the tenant ID manually."); }
    check();
    if (!Array.isArray(configured?.servers) || configured.servers.length > 200 ||
        configured.servers.some(s => !object(s) || typeof s.name !== "string" || typeof s.enabled !== "boolean"))
        fail("catalog_invalid", "Connection metadata is invalid. Enter the tenant ID manually.");
    const servers = configured.servers.filter(isMicrosoftConnection);
    if (!servers.length) fail("connection_unavailable", "No connected WorkIQ / Microsoft 365 connection. Enter the tenant ID manually.");
    const tenants = new Map();
    let unsupported = 0;
    let failed = 0;
    for (const server of servers.slice(0, maxConnections)) {
        const connection = typeof server.displayName === "string" ? server.displayName : server.name;
        try {
            const tools = await mcp.listTools({ serverName: server.name });
            check();
            if (!hasTenantTools(tools?.tools)) { unsupported++; continue; }
            const catalog = metadata(await mcp.callTool({ serverName: server.name, toolName: "search_paths",
                arguments: { query: organization } }));
            check();
            if (!Array.isArray(catalog?.paths)) { failed++; continue; }
            if (!catalog.paths.some(p => p?.path === organization && Array.isArray(p.operations) && p.operations.includes("fetch"))) {
                unsupported++;
                continue;
            }
            const orgs = organizations(metadata(await mcp.callTool({ serverName: server.name, toolName: "fetch",
                arguments: { entityUrls: [`${organization}?$select=id,displayName`] } })));
            check();
            if (!orgs?.length) { failed++; continue; }
            for (const org of orgs) {
                const id = org.id.toLowerCase();
                const known = tenants.get(id);
                if (known) { if (!known.connections.includes(connection)) known.connections.push(connection); }
                else tenants.set(id, { id, name: org.displayName.trim() || "(unnamed tenant)", connections: [connection] });
            }
        } catch (error) {
            if (error instanceof ConfigError) throw error;
            failed++;
        }
    }
    if (unsupported === servers.length)
        fail("metadata_unsupported", "Connected Microsoft 365 / WorkIQ connections do not advertise a tenant directory lookup. Enter the tenant ID manually.");
    if (!tenants.size) fail("metadata_unavailable", "No connection returned tenant metadata. Enter the tenant ID manually.");
    const skipped = unsupported + failed + Math.max(0, servers.length - maxConnections);
    return { tenants: [...tenants.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)), skipped };
}
