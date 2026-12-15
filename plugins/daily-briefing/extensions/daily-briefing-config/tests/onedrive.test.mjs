import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { canvasUi, approveSave, fieldControl } from "./ui-harness.mjs";
import { createStore, loadSchema, startServer } from "../server.mjs";
import { createBinding } from "../binding.mjs";
import { applyEdits, localDataConfigPath, serialize, validateConfig } from "../config-io.mjs";
import { httpsUrl } from "../onedrive.mjs";

const schema = await loadSchema();
const pluginRoot = path.resolve(import.meta.dirname, "../../..");
const example = JSON.parse(await fs.readFile(new URL("../../../configuration/config.example.json", import.meta.url), "utf8"));
const rev = (binding) => {
    const { version, bindingRevision, selectionRevision } = binding.snapshot();
    return { version, bindingRevision, selectionRevision };
};
const item = (id = "root", extra = {}) => ({ id, name: id, folder: {}, parentReference: { driveId: "drive" },
    webUrl: `https://example.invalid/${id}`, ...extra });
const envelope = (data) => ({ structuredContent: { results: [{ data, statusCode: 200 }] } });
const paths = ["/me/drive", "/drives/{drive-id}/root", "/drives/{drive-id}/items/{driveItem-id}", "/drives/{drive-id}/items/{driveItem-id}/children"];
const tools = [
    { name: "fetch", inputSchema: { properties: { entityUrls: { type: "array", items: { type: "string" } } }, required: ["entityUrls"] } },
    { name: "search_paths", inputSchema: { properties: { query: { type: "string" } } } },
];
function sdk(overrides = {}) {
    const calls = [];
    const api = {
        async listConfigured() { return { servers: [{ name: "workiq", enabled: true, live: { status: "connected" } },
            { name: "unrelated", enabled: true, live: { status: "connected" } }] }; },
        async listTools(args) { calls.push({ schema: args }); return { tools }; },
        async callTool(args) {
            calls.push(args);
            if (args.toolName === "search_paths") return { structuredContent: {
                paths: paths.filter((p) => p.startsWith(args.arguments.query)).map((p) => ({ path: p, operations: ["fetch"] })),
            } };
            const [url] = args.arguments.entityUrls;
            if (url.startsWith("/me/drive?")) return envelope({ id: "drive" });
            if (url.includes("/children?")) return envelope({ value: [item("child"), { id: "file", name: "file" }] });
            if (url.includes("/root?")) return envelope(item());
            return envelope(item(url.split("/items/")[1].split("?")[0]));
        },
        ...overrides,
    };
    return { session: { rpc: { mcp: api } }, api, calls };
}
async function fixture(t, options = {}) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "db-folder-"));
    t.after(() => fs.rm(directory, { force: true, recursive: true }));
    const file = path.join(directory, "config.json");
    const value = { ...structuredClone(example), custom: { keep: true } };
    await fs.writeFile(file, serialize(value));
    const store = await createStore(file, schema);
    const mock = sdk(options.overrides);
    const binding = createBinding(store, { session: mock.session, pluginRoot, ...options });
    t.after(() => binding.close());
    const act = (action, input = {}) => binding.action(action, { ...rev(binding), ...input });
    return { directory, file, value, store, binding, act, ...mock };
}
async function browse(f) {
    const connections = await f.act("connections");
    const connection = connections.connections[0].handle;
    const root = await f.act("roots", { handle: connection });
    return { connection, root: root.folders[0].handle };
}
async function pair(f) {
    const selected = await browse(f);
    const children = await f.act("children", { handle: selected.root });
    await f.act("select", { handle: children.folders[0].handle });
    return f.act("confirm", { correspond: true });
}

test("pairing fetches canonical metadata again, stays draft-only, and preserves unknown properties through preview/save", async (t) => {
    const f = await fixture(t);
    const before = f.store.snapshot();
    const state = await pair(f);
    assert.equal(state.dirty, true);
    assert.equal(state.fields.find((v) => v.pointer === "/onedrive_web_folder").value, "https://example.invalid/child");
    assert.deepEqual(JSON.parse(await fs.readFile(f.file, "utf8")), f.value);
    await assert.rejects(f.store.mutate("save", { version: before.version, reviewedHash: before.hash }), { code: "draft_conflict" });
    await assert.rejects(f.store.mutate("save", { version: state.version, reviewedHash: before.hash }), { code: "preview_changed" });
    const preview = await f.binding.mutate("preview", rev(f.binding));
    await f.binding.mutate("save", { ...rev(f.binding), reviewedHash: preview.hash });
    const saved = JSON.parse(await fs.readFile(f.file, "utf8"));
    assert.deepEqual(saved.onedrive_folder, { drive_id: "drive", item_id: "child" });
    assert.deepEqual(saved.custom, { keep: true });
    assert.equal(f.calls.filter((c) => c.arguments?.entityUrls?.[0].startsWith("/drives/drive/items/child?")).length, 1);
    assert.ok(f.calls.every((c) => !JSON.stringify(c).includes(f.directory)));
    assert.deepEqual(f.calls.filter((c) => c.schema).map((c) => c.schema.serverName), ["workiq"]);
});

test("refresh uses persisted drive/item IDs with an explicitly chosen connection", async (t) => {
    const f = await fixture(t);
    await pair(f);
    const connections = await f.act("connections");
    const state = await f.act("refresh", { handle: connections.connections[0].handle });
    assert.equal(state.fields.find((v) => v.pointer === "/onedrive_folder/item_id").value, "child");
    assert.equal(f.calls.at(-1).arguments.entityUrls[0], "/drives/drive/items/child?$select=id,name,folder,parentReference,webUrl");
});

test("discovery combines separate fixed prefix queries before validating capabilities", async (t) => {
    const f = await fixture(t);
    await browse(f);
    assert.deepEqual(f.calls.filter((c) => c.toolName === "search_paths").map((c) => c.arguments.query), paths);
    assert.equal(f.calls.filter((c) => c.toolName === "fetch").length, 2);
});

test("discovery rejects a missing capability without fetching metadata or retrying", async (t) => {
    const f = await fixture(t, { overrides: { callTool: async (args) => ({ structuredContent: {
        paths: paths.filter((p) => p !== paths[3] && p.startsWith(args.arguments.query))
            .map((p) => ({ path: p, operations: ["fetch"] })),
    } }) } });
    const connections = await f.act("connections");
    const calls = [];
    const invoke = f.api.callTool;
    f.api.callTool = async (args) => { calls.push(args); return invoke(args); };
    await assert.rejects(f.act("roots", { handle: connections.connections[0].handle }), { code: "metadata_unavailable" });
    assert.deepEqual(calls.map((c) => c.arguments.query), paths);
    assert.ok(calls.every((c) => c.toolName === "search_paths"));
});

test("legacy URL-only configuration remains valid and is not newly verified", async (t) => {
    const f = await fixture(t);
    const value = { ...example };
    delete value.onedrive_folder;
    assert.deepEqual(validateConfig(value, schema), { errors: [], warnings: [] });
    await fs.writeFile(f.file, serialize(value));
    await f.binding.mutate("discard", rev(f.binding));
    const connections = await f.act("connections");
    const count = f.calls.length;
    await assert.rejects(f.act("refresh", { handle: connections.connections[0].handle }), { code: "legacy_url" });
    assert.equal(f.calls.length, count);
    assert.match(f.binding.snapshot().cloudStatus, /Failed \/ not refreshed/);
});

test("local links explicitly removes URL and IDs only from draft", async (t) => {
    const f = await fixture(t);
    const state = await f.act("local-links");
    assert.equal(state.fields.find((v) => v.pointer === "/onedrive_web_folder").set, false);
    assert.equal(state.fields.find((v) => v.pointer === "/onedrive_folder/drive_id").set, false);
    assert.deepEqual(JSON.parse(await fs.readFile(f.file, "utf8")), f.value);
});

test("SDK feature detection and absent connections fail without calls or fallback", async (t) => {
    const f = await fixture(t, { session: {} });
    await assert.rejects(f.act("connections"), { code: "sdk_unavailable" });
    assert.deepEqual(f.calls, []);
});
test("unavailable connection never starts or iterates unrelated servers", async (t) => {
    const f = await fixture(t, { overrides: { listConfigured: async () => ({ servers: [{ name: "other", enabled: true, live: { status: "connected" } }] }) } });
    await assert.rejects(f.act("connections"), { code: "connection_unavailable" });
    assert.deepEqual(f.calls, []);
});
test("multiple matching connections require an explicit opaque selection", async (t) => {
    const f = await fixture(t, { overrides: { listConfigured: async () => ({ servers: [
        { name: "workiq-one", enabled: true, live: { status: "connected" } },
        { name: "workiq-two", enabled: true, live: { status: "connected" } },
    ] }) } });
    const result = await f.act("connections");
    assert.equal(result.connections.length, 2);
    assert.deepEqual(f.calls, []);
    await assert.rejects(f.act("roots", { handle: "workiq-one" }), { code: "connection_unavailable" });
    await f.act("roots", { handle: result.connections[1].handle });
    assert.equal(f.calls.at(-1).serverName, "workiq-two");
});
test("permission denial is value-free and leaves saved config intact", async (t) => {
    const f = await fixture(t, { overrides: { callTool: async () => { throw new Error("private/token/url"); } } });
    const connections = await f.act("connections");
    await assert.rejects(f.act("roots", { handle: connections.connections[0].handle }), (error) =>
        error.code === "metadata_failed" && !error.message.includes("private"));
    assert.deepEqual(JSON.parse(await fs.readFile(f.file, "utf8")), f.value);
});
test("connected tool schemas must expose the fixed supported operations", async (t) => {
    const f = await fixture(t, { overrides: { listTools: async () => ({ tools: [] }) } });
    const result = await f.act("connections");
    await assert.rejects(f.act("roots", { handle: result.connections[0].handle }), { code: "metadata_unavailable" });
    assert.equal(f.calls.length, 0);
});
test("unknown MCP envelopes and unsuccessful fetch status fail closed", async (t) => {
    const f = await fixture(t);
    const connections = await f.act("connections");
    f.api.callTool = async () => ({ content: [{ type: "text", text: "not JSON" }] });
    await assert.rejects(f.act("roots", { handle: connections.connections[0].handle }), { code: "metadata_malformed" });
    f.api.callTool = async (args) => args.toolName === "search_paths" ?
        { structuredContent: { paths: paths.map((p) => ({ path: p, operations: ["fetch"] })) } } :
        { structuredContent: { results: [{ statusCode: 403, data: {} }] } };
    await assert.rejects(f.act("roots", { handle: connections.connections[0].handle }), { code: "metadata_failed" });
});
test("one page excludes files and clearly reports unsupported continuation without following URLs", async (t) => {
    const f = await fixture(t);
    const { root } = await browse(f);
    const calls = [];
    f.api.callTool = async (args) => {
        calls.push(args);
        return envelope({ value: [item("child"), { id: "file", name: "file" }],
            "@odata.nextLink": "https://untrusted.invalid/?$skiptoken=private" });
    };
    const result = await f.act("children", { handle: root });
    assert.equal(result.folders.length, 1);
    assert.equal(result.folders[0].name, "child");
    assert.equal(result.incomplete, true);
    assert.match(result.notice, /Incomplete list/);
    assert.doesNotMatch(JSON.stringify(result), /skiptoken|untrusted/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].toolName, "fetch");
    assert.deepEqual(calls[0].arguments.entityUrls, ["/drives/drive/items/root/children?$select=id,name,folder,parentReference,webUrl&$top=50"]);
});
test("folder page accepts exactly 50 items and makes only one bounded request", async (t) => {
    const f = await fixture(t);
    const { root } = await browse(f);
    const calls = [];
    f.api.callTool = async (args) => {
        calls.push(args);
        return envelope({ value: Array.from({ length: 50 }, (_, i) => item(`child-${i}`)),
            "@odata.nextLink": "https://untrusted.invalid/next" });
    };
    const result = await f.act("children", { handle: root });
    assert.equal(result.folders.length, 50);
    assert.equal(result.incomplete, true);
    assert.equal(calls.length, 1);
    assert.match(calls[0].arguments.entityUrls[0], /&\$top=50$/);
});
test("folder page rejects 51 items without following continuation", async (t) => {
    const f = await fixture(t);
    const { root } = await browse(f);
    const calls = [];
    f.api.callTool = async (args) => {
        calls.push(args);
        return envelope({ value: Array.from({ length: 51 }, (_, i) => item(`child-${i}`)),
            "@odata.nextLink": "https://untrusted.invalid/next" });
    };
    await assert.rejects(f.act("children", { handle: root }), { code: "metadata_malformed" });
    assert.equal(calls.length, 1);
    assert.match(calls[0].arguments.entityUrls[0], /&\$top=50$/);
});
test("malformed collection pagination is rejected", async (t) => {
    const f = await fixture(t);
    const { root } = await browse(f);
    f.api.callTool = async () => envelope({ value: [], "@odata.nextLink": {} });
    await assert.rejects(f.act("children", { handle: root }), { code: "metadata_malformed" });
});
test("selection requires explicit correspondence and rejects changed IDs and files on refetch", async (t) => {
    const f = await fixture(t);
    const { root } = await browse(f);
    await f.act("select", { handle: root });
    await assert.rejects(f.act("confirm", { correspond: false }), { code: "pair_confirmation" });
    f.api.callTool = async () => envelope(item("wrong-id"));
    await assert.rejects(f.act("confirm", { correspond: true }), { code: "metadata_malformed" });
    f.api.callTool = async () => envelope(item("root", { folder: null }));
    await assert.rejects(f.act("confirm", { correspond: true }), { code: "metadata_malformed" });
});
test("canonical folder metadata rejects inconsistent drives and unsafe URLs", async (t) => {
    const f = await fixture(t);
    const { root } = await browse(f);
    await f.act("select", { handle: root });
    f.api.callTool = async () => envelope(item("root", { parentReference: { driveId: "other" } }));
    await assert.rejects(f.act("confirm", { correspond: true }), { code: "metadata_malformed" });
    f.api.callTool = async () => envelope(item("root", { webUrl: "https://user:pass@example.invalid/folder" }));
    await assert.rejects(f.act("confirm", { correspond: true }), { code: "metadata_malformed" });
    assert.equal(httpsUrl("file:///data"), false);
    assert.equal(httpsUrl("https:///missing-host"), false);
});

test("read-only fields reject generic set/unset and validators enforce paired config", () => {
    assert.throws(() => applyEdits(example, [{ op: "set", keys: ["onedrive_web_folder"], value: "C:\\DATA" }], schema), { code: "readonly" });
    assert.throws(() => applyEdits(example, [{ op: "unset", keys: ["onedrive_folder", "item_id"] }], schema), { code: "readonly" });
    const invalid = { ...example, onedrive_folder: { drive_id: "" }, onedrive_web_folder: "C:\\DATA" };
    assert.ok(validateConfig(invalid, schema).errors.length >= 3);
    const missing = { ...example };
    delete missing.onedrive_web_folder;
    assert.ok(validateConfig(missing, schema).errors.includes("/onedrive_web_folder: required"));
});

test("Windows and macOS path dialects use platform path APIs without native Windows dependencies", () => {
    assert.equal(localDataConfigPath("C:\\Private\\OneDrive\\DATA", path.win32), "C:\\Private\\OneDrive\\DATA\\config.json");
    assert.equal(localDataConfigPath("/Volumes/CloudStorage/OneDrive/DATA", path.posix), "/Volumes/CloudStorage/OneDrive/DATA/config.json");
    assert.throws(() => localDataConfigPath("C:relative", path.win32), { code: "path_invalid" });
    assert.throws(() => localDataConfigPath("\\DATA", path.win32), { code: "path_invalid" });
    assert.throws(() => localDataConfigPath("/DATA", path.win32), { code: "path_invalid" });
    assert.throws(() => localDataConfigPath("\\\\server\\share", path.win32), { code: "path_invalid" });
    assert.throws(() => localDataConfigPath("relative/DATA", path.posix), { code: "path_invalid" });
    assert.throws(() => localDataConfigPath("//server/share", path.posix), { code: "path_invalid" });
});
test("local Validate/Use keeps dirty drafts until explicit discard; Cancel preserves binding and files", async (t) => {
    const f = await fixture(t);
    const second = path.join(f.directory, "second");
    await fs.mkdir(second);
    const secondFile = path.join(second, "config.json");
    await fs.writeFile(secondFile, serialize({ ...example, timezone: "UTC" }));
    const secondStore = await createStore(secondFile, schema);
    const binding = createBinding(f.store, { pluginRoot, getStore: async () => secondStore });
    t.after(() => binding.close());
    await binding.mutate("edit", { ...rev(binding), edits: [{ op: "set", keys: ["timezone"], value: "changed" }] });
    const local = await binding.action("validate-local", { ...rev(binding), directory: second });
    await assert.rejects(binding.action("use-local", { ...rev(binding), handle: local.local.handle }), { code: "dirty_draft" });
    await binding.action("cancel", rev(binding));
    assert.equal(binding.file, f.file);
    assert.equal(binding.snapshot().dirty, true);
    await assert.rejects(binding.action("use-local", { ...rev(binding), handle: local.local.handle, dirtyChoice: "discard" }), { code: "selection_stale" });
    const validated = await binding.action("validate-local", { ...rev(binding), directory: second });
    await binding.action("use-local", { ...rev(binding), handle: validated.local.handle, dirtyChoice: "discard" });
    assert.equal(binding.file, secondFile);
    assert.equal(binding.snapshot().fields.find((v) => v.pointer === "/timezone").value, "UTC");
    assert.deepEqual(JSON.parse(await fs.readFile(f.file, "utf8")), f.value);
    assert.equal(f.store.snapshot().dirty, false);
});

function deferred() {
    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    return { promise, resolve };
}
test("single operation per shared store, cancellation and close suppress late SDK results", async (t) => {
    const f = await fixture(t);
    const { root } = await browse(f);
    await f.act("select", { handle: root });
    const pending = deferred();
    const started = deferred();
    f.api.callTool = async () => { started.resolve(); return pending.promise; };
    const lookup = f.act("confirm", { correspond: true });
    await started.promise;
    const other = createBinding(f.store, { session: f.session, pluginRoot });
    await assert.rejects(other.action("connections", rev(other)), { code: "metadata_busy" });
    await f.act("cancel");
    await assert.rejects(lookup, { code: "metadata_cancelled" });
    await assert.rejects(other.action("connections", rev(other)), { code: "metadata_busy" });
    t.after(() => other.close());
    pending.resolve(envelope(item()));
    await new Promise(setImmediate);
    assert.equal(f.store.snapshot().dirty, false);
    const next = await other.action("connections", rev(other));
    assert.equal(next.connections.length, 1);
});
test("shared-store edits invalidate in-flight results and old folder handles", async (t) => {
    const f = await fixture(t);
    const { root } = await browse(f);
    await f.act("select", { handle: root });
    const pending = deferred();
    const started = deferred();
    f.api.callTool = async () => { started.resolve(); return pending.promise; };
    const lookup = f.act("confirm", { correspond: true });
    await started.promise;
    await f.store.mutate("edit", { version: f.store.snapshot().version, edits: [{ op: "set", keys: ["timezone"], value: "UTC" }] });
    pending.resolve(envelope(item()));
    await assert.rejects(lookup, { code: "selection_stale" });
    await assert.rejects(f.act("select", { handle: root }), { code: "selection_invalid" });
    assert.equal(f.store.snapshot().fields.find((v) => v.pointer === "/onedrive_folder/item_id").value, "example-folder-id");
});
test("timeout has no retries, holds the shared lease until settlement and ignores late metadata", async (t) => {
    const f = await fixture(t, { timeoutMs: 10 });
    const { root } = await browse(f);
    await f.act("select", { handle: root });
    const pending = deferred();
    let calls = 0;
    f.api.callTool = async () => { calls++; return pending.promise; };
    await assert.rejects(f.act("confirm", { correspond: true }), { code: "metadata_timeout" });
    assert.equal(calls, 1);
    await assert.rejects(f.act("connections"), { code: "metadata_busy" });
    pending.resolve(envelope(item()));
    await new Promise(setImmediate);
    assert.equal(f.store.snapshot().dirty, false);
    const next = await f.act("connections");
    assert.equal(next.connections.length, 1);
    assert.equal(calls, 1);
});
test("rebind during lookup cancels old work without moving configuration", async (t) => {
    const f = await fixture(t);
    const second = path.join(f.directory, "second");
    await fs.mkdir(second);
    const target = await createStore(path.join(second, "config.json"), schema);
    const binding = createBinding(f.store, { session: f.session, pluginRoot, getStore: async () => target });
    t.after(() => binding.close());
    const act = (action, input = {}) => binding.action(action, { ...rev(binding), ...input });
    const local = await act("validate-local", { directory: second });
    const selected = await browse({ act });
    const pending = deferred();
    const started = deferred();
    f.api.callTool = async () => { started.resolve(); return pending.promise; };
    const lookup = act("children", { handle: selected.root });
    await started.promise;
    const cancelled = assert.rejects(lookup, { code: "metadata_cancelled" });
    await act("use-local", { handle: local.local.handle });
    await cancelled;
    pending.resolve(envelope({ value: [item("child")] }));
    await new Promise(setImmediate);
    assert.equal(binding.file, path.join(second, "config.json"));
    assert.equal(binding.snapshot().exists, false);
    assert.deepEqual(await fs.readdir(second), []);
});
test("authenticated loopback startup and folder routes preserve transport and conflict protections", async (t) => {
    const f = await fixture(t);
    const server = await startServer(f.store, { session: f.session, pluginRoot });
    t.after(() => server.close());
    const request = (action, body) => fetch(`${server.origin}/api/folders/${action}`, {
        method: "POST", headers: { Authorization: `Bearer ${server.token}`, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const ready = await fetch(`${server.origin}/api/state`, { headers: { Authorization: `Bearer ${server.token}` } });
    assert.equal(ready.status, 200);
    assert.equal((await ready.json()).exists, true);
    const connections = await request("connections", rev(server.binding));
    assert.equal(connections.status, 200);
    assert.equal((await request("connections", { version: 0 })).status, 409);
    const readonly = await fetch(`${server.origin}/api/edit`, {
        method: "POST",
        headers: { Authorization: `Bearer ${server.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ...rev(server.binding), edits: [{ op: "set", keys: ["onedrive_web_folder"], value: f.directory }] }),
    });
    assert.equal((await readonly.json()).error, "readonly");
    const forbidden = await fetch(`${server.origin}/api/folders/connections`, {
        method: "POST",
        headers: { Authorization: `Bearer ${server.token}`, "Content-Type": "application/json", Origin: "https://untrusted.invalid" },
        body: JSON.stringify(rev(server.binding)),
    });
    assert.equal(forbidden.status, 403);
    const current = rev(server.binding);
    const local = await request("local-links", current);
    assert.equal(local.status, 200);
    const preview = await server.binding.mutate("preview", rev(server.binding));
    await fs.writeFile(f.file, serialize({ ...f.value, externallyChanged: true }));
    await assert.rejects(server.binding.mutate("save", { ...rev(server.binding), reviewedHash: preview.hash }), { code: "stale" });
});

    test("malformed configured servers and connected tool entries fail explicitly", async (t) => {
        const f = await fixture(t);
        f.api.listConfigured = async () => ({ servers: [null] });
        await assert.rejects(f.act("connections"), { code: "metadata_malformed" });
        f.api.listConfigured = sdk().api.listConfigured;
        const connections = await f.act("connections");
        f.api.listTools = async () => ({ tools: [null] });
        await assert.rejects(f.act("roots", { handle: connections.connections[0].handle }), { code: "metadata_malformed" });
    });
    test("closing the active panel cancels lookup and rejects late results", async (t) => {
        const f = await fixture(t);
        const { root } = await browse(f);
        const pending = deferred();
        const started = deferred();
        f.api.callTool = async () => { started.resolve(); return pending.promise; };
        const lookup = f.act("children", { handle: root });
        await started.promise;
        f.binding.close();
        await assert.rejects(lookup, { code: "metadata_cancelled" });
        pending.resolve(envelope({ value: [item("child")] }));
        await new Promise(setImmediate);
        assert.equal(f.store.snapshot().dirty, false);
    });
    test("local Validate rejects missing, plugin and network roots without changing binding", async (t) => {
        const f = await fixture(t);
        await assert.rejects(f.act("validate-local", { directory: path.join(f.directory, "missing") }), { code: "path_invalid" });
        await assert.rejects(f.act("validate-local", { directory: pluginRoot }), { code: "path_invalid" });
        await assert.rejects(f.act("validate-local", { directory: "//server/share" }), { code: "path_invalid" });
        assert.equal(f.binding.file, f.file);
    });
    test("only backend handles select folders; browser tool names, IDs and paths cannot become calls", async (t) => {
        const f = await fixture(t);
        await assert.rejects(f.act("select", { handle: "drive/root", serverName: "other", toolName: "fetch", entityUrls: ["/private"] }), { code: "selection_invalid" });
        assert.deepEqual(f.calls, []);
    });
    test("stale draft, binding and selection revisions are rejected before metadata calls", async (t) => {
        const f = await fixture(t);
        const old = rev(f.binding);
        await f.act("connections");
        await assert.rejects(f.binding.action("connections", old), { code: "selection_stale" });
        await assert.rejects(f.act("connections", { bindingRevision: "wrong" }), { code: "selection_stale" });
        await assert.rejects(f.act("connections", { version: -1 }), { code: "selection_stale" });
        assert.deepEqual(f.calls, []);
    });
    test("pairing preserves future properties inside the known binding object", async (t) => {
        const f = await fixture(t);
        const value = { ...f.value, onedrive_folder: { ...f.value.onedrive_folder, future: true } };
        await fs.writeFile(f.file, serialize(value));
        await f.binding.mutate("discard", rev(f.binding));
        const result = await pair(f);
        assert.deepEqual(result.unknown, ["/onedrive_folder/future", "/custom"]);
        const preview = await f.binding.mutate("preview", rev(f.binding));
        await f.binding.mutate("save", { ...rev(f.binding), reviewedHash: preview.hash });
        assert.equal(JSON.parse(await fs.readFile(f.file, "utf8")).onedrive_folder.future, true);
    });

    async function ui(f, requests = []) {
        return canvasUi(async (route, options) => {
                requests.push({ route, method: options.method });
                try {
                    const input = options.body ? JSON.parse(options.body) : undefined;
                    const data = route === "/api/state" ? f.binding.snapshot() : route.startsWith("/api/folders/") ?
                        await f.binding.action(route.slice(13), input) : await f.binding.mutate(route.slice(5), input);
                    return { ok: true, json: async () => data };
                } catch (error) { return { ok: false, json: async () => ({ message: error.message }) }; }
        });
    }
    test("Canvas UI connects, selects, confirms, previews and saves through read-only metadata fields", async (t) => {
        const f = await fixture(t);
        const get = await ui(f);
        assert.equal(get("save").disabled, true);
        await get("find-connections").events.click();
        await get("connections").children[0].events.click();
        await get("online-folders").children[0].children.at(-1).events.click();
        assert.match(get("selected-folder").textContent, /https:\/\/example.invalid\/root/);
        get("correspond").checked = true;
        await get("confirm-pair").events.click();
        assert.equal(get("confirm-save").disabled, true);
        const general = get("tab-panel");
        const urlField = general.children.find((node) => node.children?.[0]?.children?.[1]?.children?.[0]?.children?.[0] === "onedrive_web_folder");
        assert.equal(urlField.children[1].readOnly, true);
        assert.equal(urlField.children[0].children[0].disabled, true);
        await get("preview").events.click();
        assert.equal(get("save").disabled, false);
        await approveSave(get);
        assert.equal(JSON.parse(await fs.readFile(f.file, "utf8")).onedrive_web_folder, "https://example.invalid/root");
        assert.equal(get("save").disabled, true);
    });
    test("Canvas UI requires local validation, preserves binding on Cancel, and shows lookup failures", async (t) => {
        const f = await fixture(t);
        const get = await ui(f);
        get("data-directory").value = f.directory;
        await get("validate-local").events.click();
        assert.equal(get("use-local").disabled, false);
        await get("cancel-folders").events.click();
        assert.equal(get("use-local").disabled, true);
        assert.equal(f.binding.file, f.file);
        f.api.listConfigured = async () => ({ servers: [] });
        await get("find-connections").events.click();
        assert.match(get("cloud-status").textContent, /Failed \/ not refreshed/);
        assert.match(get("messages").children[0].children[0], /No connected/);
    });

test("Canvas failed Save refreshes revisions, keeps draft, invalidates preview and permits edit, preview and save", async (t) => {
    const f = await fixture(t);
    await pair(f);
    const requests = [];
    const get = await ui(f, requests);
    await get("preview").events.click();
    assert.equal(get("save").disabled, false);
    // Fail after binding invalidation, without changing the saved file revision.
    // A real disk conflict instead requires explicit Reload (covered below).
    const mutate = f.store.mutate;
    let failSave = true;
    f.store.mutate = async (action, ...args) => {
        if (action === "save" && failSave) {
            failSave = false;
            throw new Error("Synthetic write permission failure.");
        }
        return mutate(action, ...args);
    };
    await approveSave(get);
    assert.deepEqual(requests.slice(-2).map((r) => r.route), ["/api/save", "/api/state"]);
    assert.equal(requests.filter((r) => r.route === "/api/save").length, 1);
    assert.equal(get("confirm-save").disabled, true);
    assert.equal(get("diff").hidden, true);
    assert.equal(f.store.snapshot().dirty, true);
    assert.equal(f.store.snapshot().fields.find((v) => v.pointer === "/onedrive_web_folder").value, "https://example.invalid/child");
    assert.deepEqual(JSON.parse(await fs.readFile(f.file, "utf8")), f.value);
    const timezone = fieldControl(get, "/timezone");
    timezone.value = "UTC";
    await timezone.events.change();
    assert.equal(f.store.snapshot().fields.find((v) => v.pointer === "/timezone").value, "UTC");
    await get("preview").events.click();
    assert.equal(get("save").disabled, false);
    await get("cancel-save").click();
    await approveSave(get);
    assert.equal(f.store.snapshot().dirty, false);
    assert.equal(JSON.parse(await fs.readFile(f.file, "utf8")).timezone, "UTC");
});

test("Canvas failed Save permits explicit Reload without silently discarding the draft", async (t) => {
    const f = await fixture(t);
    await pair(f);
    const get = await ui(f);
    await get("preview").events.click();
    await fs.writeFile(f.file, serialize({ ...f.value, timezone: "UTC" }));
    await approveSave(get);
    await get("reload").events.click();
    assert.equal(f.store.snapshot().dirty, true);
    await get("reload").events.click();
    assert.equal(f.store.snapshot().dirty, false);
    assert.equal(f.store.snapshot().fields.find((v) => v.pointer === "/timezone").value, "UTC");
});

test("Canvas Cancel stays reachable during an SDK lease and suppresses late lookup results", async (t) => {
    const f = await fixture(t);
    let settle;
    let started;
    const ready = new Promise(resolve => { started = resolve; });
    const held = new Promise(resolve => { settle = resolve; });
    f.api.listConfigured = () => { started(); return held; };
    const get = await ui(f);
    const finding = get("find-connections").click();
    await ready;
    assert.equal(get("cancel-folders").disabled, false);
    await get("cancel-folders").click();
    await finding;
    assert.equal(get("connections").children.length, 0);
    assert.equal(f.store.snapshot().dirty, false);
    assert.deepEqual(JSON.parse(await fs.readFile(f.file, "utf8")), f.value);
    settle({ servers: [{ name: "workiq", enabled: true, live: { status: "connected" } }] });
    await new Promise(setImmediate);
    assert.equal(get("connections").children.length, 0);
    assert.equal(get("confirm-save").disabled, true);
});

test("Canvas metadata selections revoke approval even without changing configuration hash", async (t) => {
    const f = await fixture(t);
    await pair(f);
    const get = await ui(f);
    await get("save").click();
    get("reviewed").checked = true;
    get("reviewed").events.change();
    assert.equal(get("confirm-save").disabled, false);
    const hash = f.binding.snapshot().hash;
    await get("find-connections").click();
    assert.equal(f.binding.snapshot().hash, hash);
    assert.equal(get("confirm-save").disabled, true);
    assert.equal(get("reviewed").checked, false);
    assert.deepEqual(JSON.parse(await fs.readFile(f.file, "utf8")), f.value);
});

test("Canvas list text survives a rejected edit and cannot silently retry against refreshed revisions", async (t) => {
    const f = await fixture(t);
    const requests = [];
    const get = await ui(f, requests);
    get("search").value = "/todo/evidence_lists";
    get("search").events.input();
    await fieldControl(get, "/todo/evidence_lists").click();
    get("item-input").value = "Keep this text";
    await get("add-item").click();
    const mutate = f.store.mutate;
    f.store.mutate = async (action, ...args) => {
        if (action === "edit") throw new Error("Synthetic list write failure.");
        return mutate(action, ...args);
    };
    await get("items-form").events.submit();
    assert.match(get("items-list").textContent, /Keep this text/);
    assert.match(get("items-error").textContent, /Synthetic list write failure/);
    assert.equal(get("items-dialog").open, true);
    await get("items-form").events.submit();
    assert.equal(requests.filter(request => request.route === "/api/edit").length, 1);
    assert.match(get("items-error").textContent, /shared draft or DATA binding changed/);
    assert.deepEqual(JSON.parse(await fs.readFile(f.file, "utf8")), f.value);
});

test("Canvas DATA Validate, Save before Use and Cancel preserve both files until explicit rebinding", async (t) => {
    let target;
    const f = await fixture(t, { getStore: async () => target });
    const second = path.join(f.directory, "second");
    await fs.mkdir(second);
    const secondFile = path.join(second, "config.json");
    const secondValue = { ...example, timezone: "Europe/London" };
    await fs.writeFile(secondFile, serialize(secondValue));
    target = await createStore(secondFile, schema);
    const get = await ui(f);
    const timezone = fieldControl(get, "/timezone");
    timezone.value = "UTC";
    await timezone.events.change();
    get("data-directory").value = second;
    await get("validate-local").click();
    await get("use-local").click();
    assert.equal(f.binding.file, f.file);
    assert.match(get("messages").textContent, /Save first/);
    assert.equal(f.store.snapshot().dirty, true);
    await get("cancel-folders").click();
    assert.equal(f.binding.file, f.file);
    assert.equal(f.store.snapshot().dirty, true);
    assert.deepEqual(JSON.parse(await fs.readFile(f.file, "utf8")), f.value);
    await get("validate-local").click();
    await approveSave(get);
    await get("use-local").click();
    assert.equal(f.binding.file, secondFile);
    assert.equal(fieldControl(get, "/timezone").value, "Europe/London");
    assert.equal(JSON.parse(await fs.readFile(f.file, "utf8")).timezone, "UTC");
    assert.deepEqual(JSON.parse(await fs.readFile(secondFile, "utf8")), secondValue);
    assert.equal(get("reviewed").checked, false);
});

test("Canvas explicit Discard and use loads the chosen DATA without saving the old draft", async (t) => {
    let target;
    const f = await fixture(t, { getStore: async () => target });
    const second = path.join(f.directory, "second");
    await fs.mkdir(second);
    const secondFile = path.join(second, "config.json");
    await fs.writeFile(secondFile, serialize(example));
    target = await createStore(secondFile, schema);
    const get = await ui(f);
    const timezone = fieldControl(get, "/timezone");
    timezone.value = "UTC";
    await timezone.events.change();
    get("data-directory").value = second;
    await get("validate-local").click();
    await get("discard-use-local").click();
    assert.equal(f.binding.file, secondFile);
    assert.equal(f.store.snapshot().dirty, false);
    assert.deepEqual(JSON.parse(await fs.readFile(f.file, "utf8")), f.value);
});

test("Canvas stale list dialog cannot apply to a new DATA binding", async (t) => {
    let target;
    const f = await fixture(t, { getStore: async () => target });
    const second = path.join(f.directory, "second");
    await fs.mkdir(second);
    const secondFile = path.join(second, "config.json");
    await fs.writeFile(secondFile, serialize(example));
    target = await createStore(secondFile, schema);
    const get = await ui(f);
    get("search").value = "/todo/evidence_lists";
    get("search").events.input();
    await fieldControl(get, "/todo/evidence_lists").click();
    get("item-input").value = "Old binding intent";
    await get("add-item").click();
    const local = await f.act("validate-local", { directory: second });
    await f.act("use-local", { handle: local.local.handle });
    await get("items-form").events.submit();
    assert.match(get("items-error").textContent, /DATA binding changed/);
    assert.match(get("items-list").textContent, /Old binding intent/);
    assert.equal(target.snapshot().dirty, false);
    assert.deepEqual(JSON.parse(await fs.readFile(secondFile, "utf8")), example);
});

test("closing Save while fresh preview is pending cannot reactivate approval on a late response", async (t) => {
    const f = await fixture(t);
    await pair(f);
    let release;
    let started;
    const ready = new Promise(resolve => { started = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    const mutate = f.store.mutate;
    f.store.mutate = async (action, ...args) => {
        if (action === "preview") { started(); await gate; }
        return mutate(action, ...args);
    };
    const get = await ui(f);
    const opening = get("save").click();
    await ready;
    await get("cancel-save").click();
    release();
    await opening;
    assert.equal(get("save-dialog").open, false);
    assert.equal(get("reviewed").checked, false);
    assert.equal(get("confirm-save").disabled, true);
    assert.equal(f.store.snapshot().dirty, true);
});

test("even same-value metadata refresh invalidates an issued preview in the backend", async (t) => {
    const f = await fixture(t);
    await pair(f);
    const preview = await f.binding.mutate("preview", rev(f.binding));
    const connections = await f.act("connections");
    const refreshed = await f.act("refresh", { handle: connections.connections[0].handle });
    assert.equal(refreshed.hash, preview.hash);
    await assert.rejects(f.binding.mutate("save", { ...rev(f.binding), reviewedHash: preview.hash }), { code: "preview_changed" });
    const fresh = await f.binding.mutate("preview", rev(f.binding));
    await f.binding.mutate("save", { ...rev(f.binding), reviewedHash: fresh.hash });
    assert.equal(f.store.snapshot().dirty, false);
});

test("Preview and Save keeps the old draft before Use loads the new DATA configuration", async (t) => {
    const f = await fixture(t);
    const second = path.join(f.directory, "second");
    await fs.mkdir(second);
    const secondFile = path.join(second, "config.json");
    await fs.writeFile(secondFile, serialize({ ...example, timezone: "Europe/London" }));
    const target = await createStore(secondFile, schema);
    const binding = createBinding(f.store, { pluginRoot, getStore: async () => target });
    t.after(() => binding.close());
    await binding.mutate("edit", { ...rev(binding), edits: [{ op: "set", keys: ["timezone"], value: "UTC" }] });
    const local = await binding.action("validate-local", { ...rev(binding), directory: second });
    const preview = await binding.mutate("preview", rev(binding));
    await binding.mutate("save", { ...rev(binding), reviewedHash: preview.hash });
    await binding.action("use-local", { ...rev(binding), handle: local.local.handle });
    assert.equal(binding.file, secondFile);
    assert.equal(binding.snapshot().fields.find((field) => field.pointer === "/timezone").value, "Europe/London");
    assert.equal(JSON.parse(await fs.readFile(f.file, "utf8")).timezone, "UTC");
    assert.equal(JSON.parse(await fs.readFile(secondFile, "utf8")).timezone, "Europe/London");
});

test("Cancel invalidates a queued generic edit before its draft mutation", async (t) => {
    const f = await fixture(t);
    const editing = f.binding.mutate("edit", { ...rev(f.binding), edits: [{ op: "set", keys: ["timezone"], value: "UTC" }] });
    const rejected = assert.rejects(editing, { code: "selection_stale" });
    await f.act("cancel");
    await rejected;
    assert.equal(f.store.snapshot().dirty, false);
});

test("Cancel invalidates queued local-link removal before changing the draft", async (t) => {
    const f = await fixture(t);
    const removing = f.act("local-links");
    const rejected = assert.rejects(removing, { code: "selection_stale" });
    await f.act("cancel");
    await rejected;
    assert.equal(f.store.snapshot().fields.find((field) => field.pointer === "/onedrive_web_folder").value, f.value.onedrive_web_folder);
    assert.equal(f.store.snapshot().dirty, false);
});
