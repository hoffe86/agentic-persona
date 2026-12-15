// Shared read-only checks for the session MCP (WorkIQ / Microsoft 365) boundary.
// Callers own their error codes and messages; these helpers never throw.
export const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);

export function mcpApi(session) {
    const api = session?.rpc?.mcp;
    return api && ["listConfigured", "listTools", "callTool"].every(key => typeof api[key] === "function") ? api : null;
}

export const validServers = configured => Array.isArray(configured?.servers) && configured.servers.length <= 200 &&
    configured.servers.every(s => isObject(s) && typeof s.name === "string" && typeof s.enabled === "boolean");

// Configuration identity is only the candidate filter; capability is proven per connection.
export const isWorkIqConnection = s => s.enabled && s.live?.status === "connected" &&
    /work\s*iq|microsoft\s*365/iu.test(`${s.name} ${s.displayName ?? ""} ${s.sourcePlugin ?? ""}`);

const schema = (tools, name) => Array.isArray(tools) ? tools.find(t => isObject(t) && t.name === name)?.inputSchema : undefined;

export function hasFetchTool(tools) {
    const fetch = schema(tools, "fetch");
    return fetch?.properties?.entityUrls?.type === "array" && fetch.properties.entityUrls.items?.type === "string" &&
        Array.isArray(fetch.required) && fetch.required.includes("entityUrls");
}

export const hasSearchPaths = tools => schema(tools, "search_paths")?.properties?.query?.type === "string";
