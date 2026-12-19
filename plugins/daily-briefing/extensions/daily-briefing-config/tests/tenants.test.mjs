// Imported by onedrive.test.mjs so the profile's existing Node gate runs these.
import { test } from "node:test";
import { domAssert as assert } from "./ui-harness.mjs";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createStore, loadSchema, startServer } from "../server/server.mjs";
import { serialize } from "../server/config-io.mjs";
import { listTenants } from "../services/tenants.mjs";
import { canvasUi, fieldControl, approveSave } from "./ui-harness.mjs";

const schema = await loadSchema();
const example = JSON.parse(await fs.readFile(new URL("../../../configuration/config.example.json", import.meta.url), "utf8"));
const contoso = "11111111-2222-3333-4444-555555555555";
const fabrikam = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const envelope = data => ({ structuredContent: { results: [{ statusCode: 200, data }] } });
const tools = [
    { name: "fetch", inputSchema: { required: ["entityUrls"], properties: { entityUrls: { type: "array", items: { type: "string" } } } } },
    { name: "search_paths", inputSchema: { properties: { query: { type: "string" } } } },
];
const organizationPath = { path: "/organization", operations: ["fetch"] };

function session(orgs, calls = [], paths = () => [organizationPath]) {
    return { rpc: { mcp: {
        async listConfigured() {
            return { servers: [
                { name: "workiq-a", displayName: "WorkIQ Contoso", enabled: true, live: { status: "connected" } },
                { name: "workiq-b", enabled: true, live: { status: "connected" } },
                { name: "workiq-off", enabled: false, live: { status: "connected" } },
                { name: "other", enabled: true, live: { status: "connected" } }] };
        },
        async listTools() { return { tools }; },
        async callTool(args) {
            calls.push(args);
            return args.toolName === "search_paths" ? { structuredContent: { paths: paths(args.serverName) } } : orgs[args.serverName];
        },
    } } };
}

test("tenant lookup reads only organization metadata from connected Microsoft 365 connections", async () => {
    const calls = [];
    const result = await listTenants(session({
        "workiq-a": envelope({ value: [{ id: fabrikam.toUpperCase(), displayName: "Fabrikam" }] }),
        "workiq-b": envelope({ value: [{ id: contoso, displayName: "Contoso" }, { id: fabrikam, displayName: "Fabrikam" }] }),
    }, calls), () => {});
    assert.deepEqual(calls.map(call => [call.serverName, call.toolName, call.arguments]), [
        ["workiq-a", "search_paths", { query: "/organization" }],
        ["workiq-a", "fetch", { entityUrls: ["/organization?$select=id,displayName"] }],
        ["workiq-b", "search_paths", { query: "/organization" }],
        ["workiq-b", "fetch", { entityUrls: ["/organization?$select=id,displayName"] }]]);
    assert.deepEqual(result, { skipped: 0, tenants: [
        { id: contoso, name: "Contoso", connections: ["workiq-b"] },
        { id: fabrikam, name: "Fabrikam", connections: ["WorkIQ Contoso", "workiq-b"] }] });
});

test("tenant lookup skips invalid organization metadata and fails when nothing is usable", async () => {
    const partial = await listTenants(session({
        "workiq-a": envelope({ value: [{ id: "not-a-guid", displayName: "Bad" }] }),
        "workiq-b": envelope({ value: [{ id: contoso, displayName: "Contoso" }] }),
    }), () => {});
    assert.deepEqual(partial, { skipped: 1, tenants: [{ id: contoso, name: "Contoso", connections: ["workiq-b"] }] });
    await assert.rejects(listTenants(session({ "workiq-a": { isError: true }, "workiq-b": envelope({}) }), () => {}),
        { code: "metadata_unavailable" });
    await assert.rejects(listTenants(undefined, () => {}), { code: "sdk_unavailable" });
});

test("connected WorkIQ without an organization capability reports unsupported without fetching or falling back", async () => {
    const calls = [];
    await assert.rejects(listTenants(session({}, calls, () => [
        { path: "/organization/{id}", operations: ["fetch"] },
        { path: "/organization", operations: ["update"] },
    ]), () => {}), { code: "metadata_unsupported" });
    assert.deepEqual(calls.map(call => [call.serverName, call.toolName]), [
        ["workiq-a", "search_paths"], ["workiq-b", "search_paths"],
    ]);
});

async function picker(t, workiqSession) {
    const directory = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "db-tenants-"));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const file = path.join(directory, "config.json");
    await fs.writeFile(file, serialize(example));
    const store = await createStore(file, schema);
    const server = await startServer(store, { session: workiqSession, timeoutMs: 2000 });
    t.after(() => server.close());
    const requests = [];
    const get = await canvasUi(async (route, init) => {
        requests.push({ route, body: init.body && JSON.parse(init.body) });
        return fetch(server.origin + route, { ...init, headers: { ...init.headers, Authorization: `Bearer ${server.token}` } });
    });
    t.after(() => get.close());
    return { file, get, requests, server };
}

test("tenant picker lists Name - Tenant Id and applies the ID only to the draft until approved", async t => {
    const { file, get, requests } = await picker(t, session({
        "workiq-a": envelope({ value: [{ id: contoso, displayName: "Contoso" }] }),
        "workiq-b": envelope({ value: [{ id: fabrikam, displayName: "Fabrikam" }] }),
    }));
    const original = await fs.readFile(file, "utf8");
    await get("tenant-field-microsoft_tenant_id-choose").click();
    await get.settle();
    const results = get("tenant-field-microsoft_tenant_id-results");
    assert.deepEqual([...results.querySelectorAll("label")].map(label => label.textContent),
        [`Contoso - ${contoso}`, `Fabrikam - ${fabrikam}`]);
    const search = get("tenant-field-microsoft_tenant_id-search");
    search.value = "fabrikam"; await search.events.input();
    await results.querySelector(`input[value="${fabrikam}"]`).click();
    assert.equal(fieldControl(get, "/microsoft_tenant_id").value, example.microsoft_tenant_id);
    await get("tenant-field-microsoft_tenant_id-apply").click();
    assert.equal(get("tenant-field-microsoft_tenant_id-dialog").open, false);
    assert.equal(fieldControl(get, "/microsoft_tenant_id").value, fabrikam);
    assert.deepEqual(requests.filter(request => request.route === "/api/edit").map(request => request.body.edits),
        [[{ keys: ["microsoft_tenant_id"], op: "set", value: fabrikam }]]);
    assert.equal(await fs.readFile(file, "utf8"), original);
    await approveSave(get);
    assert.equal(JSON.parse(await fs.readFile(file, "utf8")).microsoft_tenant_id, fabrikam);
});

test("tenant capability loss on refresh leaves the previous choice unapplied", async t => {
    let advertised = true;
    const { get, requests, server } = await picker(t, session({
        "workiq-a": envelope({ value: [{ id: fabrikam, displayName: "Fabrikam" }] }),
    }, [], server => advertised && server === "workiq-a" ? [organizationPath] : []));
    const id = "tenant-field-microsoft_tenant_id";
    const oneDriveStatus = server.binding.snapshot().cloudStatus;
    await get(`${id}-choose`).click();
    assert.match(get(`${id}-dialog`).textContent, /1 connection\(s\) returned no tenant metadata/);
    await get(`${id}-results`).querySelector("input").click();
    assert.equal(get(`${id}-apply`).disabled, false);
    advertised = false;
    await get(`${id}-refresh`).click();
    assert.match(get(`${id}-error`).textContent, /do not advertise a tenant directory lookup/);
    assert.equal(get(`${id}-apply`).disabled, true);
    assert.equal(fieldControl(get, "/microsoft_tenant_id").value, example.microsoft_tenant_id);
    assert.equal(requests.some(r => r.route === "/api/edit"), false);
    assert.equal(server.binding.snapshot().cloudStatus, oneDriveStatus);
});
