// Imported by onedrive.test.mjs so the profile's existing Node gate runs these.
import { test } from "node:test";
import { domAssert as assert } from "./ui-harness.mjs";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createStore, loadSchema, startServer } from "../server/server.mjs";
import { createBinding } from "../server/binding.mjs";
import { createMailbox } from "../services/mailbox.mjs";
import { serialize } from "../server/config-io.mjs";
import { canvasUi, fieldControl, approveSave } from "./ui-harness.mjs";

const schema = await loadSchema();
const example = JSON.parse(await fs.readFile(new URL("../../../configuration/config.example.json", import.meta.url), "utf8"));
const projection = "id,displayName,parentFolderId,childFolderCount";
const rootPath = `/me/mailFolders?$select=${projection}&$top=50`;
const rulesPath = "/me/mailFolders/inbox/messageRules?$select=id,displayName,isEnabled&$top=50";
const folder = (id, displayName = id, parentFolderId = "mailbox-root", childFolderCount = 0) =>
    ({ id, displayName, parentFolderId, childFolderCount });
const envelope = data => ({ structuredContent: { results: [{ statusCode: 200, data }] } });
const rev = binding => {
    const { version, bindingRevision, selectionRevision } = binding.snapshot();
    return { version, bindingRevision, selectionRevision };
};
const fieldValue = (binding, field = "priority_folders") => binding.snapshot().fields.find(f => f.pointer === `/mail/${field}`)?.value;
const root = view => view.collections.find(c => c.handle === view.root);
const nextLink = (skip = "50", collection = "/me/mailFolders", select = projection) =>
    `${collection}?%24select=${encodeURIComponent(select)}&%24top=50&%24skip=${skip}`;
const deferred = () => {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
};
async function fixture(t, options = {}) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "db-mailbox-"));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const file = path.join(directory, "config.json");
    const config = structuredClone(options.config ?? example);
    config.future = { untouched: true };
    await fs.writeFile(file, serialize(config));
    const store = await createStore(file, schema);
    const calls = [];
    const mcp = {
        async listConfigured() {
            calls.push({ kind: "configured" });
            return { servers: [{ name: "workiq-a", enabled: true, live: { status: "connected" } },
                { name: "workiq-b", enabled: true, live: { status: "connected" } },
                { name: "other", enabled: true, live: { status: "connected" } }] };
        },
        async listTools(args) {
            calls.push({ kind: "tools", ...args });
            // Deliberately no search_paths/get_schema. Rules work without discovery.
            return { tools: [{ name: "fetch", inputSchema: { required: ["entityUrls"],
                properties: { entityUrls: { type: "array", items: { type: "string" } } } } }] };
        },
        async callTool(args) {
            calls.push(args);
            return options.fetch ? options.fetch(args.arguments.entityUrls[0], args) :
                envelope({ value: [folder("inbox", "Inbox", "mailbox-root", 1)] });
        },
        ...options.mcp,
    };
    const session = options.noSdk ? undefined : { rpc: { mcp } };
    const binding = createBinding(store, { session, timeoutMs: options.timeoutMs, getStore: options.getStore,
        pluginRoot: path.resolve(import.meta.dirname, "../../..") });
    t.after(() => binding.close());
    let generation;
    const act = async (action, input = {}) => {
        const result = await binding.mailboxAction(action, { ...rev(binding), generation, ...input });
        if (result.generation) generation = result.generation;
        return result;
    };
    const open = async (field = "priority_folders") => {
        await act("open", { field });
        const connections = await act("connections");
        const connected = await act("connect", { handle: connections.connections[0].handle });
        return { connections, connected };
    };
    const apply = (view, handles, existing = [], field = view.field, expected = rev(binding)) =>
        binding.mutate("edit", { ...expected,
            edits: [{ keys: ["mail", field], op: "set", value: [...existing, ...handles.map(() => null)] }],
            catalog: { generation: view.generation, field,
                picks: handles.map((handle, index) => ({ index: existing.length + index, handle })) },
        });
    return { file, directory, store, binding, session, mcp, calls, act, open, apply };
}
async function ui(t, f) {
    const server = await startServer(f.store, { session: f.session, timeoutMs: 2000 });
    t.after(() => server.close());
    const requests = [];
    const get = await canvasUi(async (route, options) => {
        requests.push({ route, body: options.body ? JSON.parse(options.body) : null });
        return fetch(server.origin + route, { ...options, headers: { ...options.headers, Authorization: `Bearer ${server.token}` } });
    });
    const edit = async (field = "priority_folders") => {
        get("search").value = `/mail/${field}`;
        await get("search").events.input();
        await fieldControl(get, `/mail/${field}`).click();
    };
    const load = async () => {
        await get("mailbox-load").click();
        await get("mailbox-connections").children[0].click();
    };
    return { get, server, requests, edit, load };
}

test("mailbox exact read-only SDK calls use only the selected connection and preserve all revisions", async t => {
    const f = await fixture(t);
    const before = f.binding.snapshot();
    const opened = await f.open();
    assert.equal(f.calls.filter(c => c.toolName).length, 0);
    const view = await f.act("browse");
    assert.deepEqual(f.calls.filter(c => c.toolName), [{
        serverName: "workiq-a", toolName: "fetch", arguments: { entityUrls: [rootPath] },
    }]);
    assert.deepEqual(f.binding.snapshot(), before);
    assert.equal(root(view).items[0].value, "Inbox");
    assert.equal(opened.connections.connections.length, 2);
    assert.ok(!JSON.stringify(view).includes("mailbox-root"));
    assert.ok(!JSON.stringify(f.calls).includes(f.directory));
    await f.act("cancel");
    assert.deepEqual(f.binding.snapshot(), before);
});

test("enabled rules use the documented fixed endpoint independently of missing path discovery", async t => {
    const f = await fixture(t, { fetch: () => envelope({ value: [
        { id: "one", displayName: "  Ärger / * Rule  ", isEnabled: true },
        { id: "off", displayName: "Disabled", isEnabled: false },
    ] }) });
    await f.open("priority_rule_names");
    const view = await f.act("browse");
    assert.deepEqual(f.calls.filter(c => c.toolName).map(c => c.arguments.entityUrls[0]), [rulesPath]);
    assert.deepEqual(root(view).items.map(i => [i.value, i.reason]), [["  Ärger / * Rule  ", ""]]);
    await f.apply(view, [root(view).items[0].handle], ["Disabled", "*", "unknown", "unknown"]);
    assert.deepEqual(fieldValue(f.binding, "priority_rule_names"), ["Disabled", "*", "unknown", "unknown", "  Ärger / * Rule  "]);
});

test("lazy child collections are cached and exact ancestor display names omit the mailbox root", async t => {
    const f = await fixture(t, { fetch: url => envelope({ value: url === rootPath ?
        [folder("root-id", " INböx ", "mailbox-root", 1)] : [folder("child-id", " 客戶 ", "root-id")] }) });
    await f.open();
    const view = await f.act("browse");
    const parent = root(view).items[0].handle;
    const children = await f.act("browse", { handle: parent });
    assert.equal(children.collections[1].items[0].value, " INböx / 客戶 ");
    assert.equal(children.collections[1].items[0].reason, "");
    await f.act("browse", { handle: parent });
    assert.equal(f.calls.filter(c => c.toolName).length, 2);
    assert.equal(f.calls.at(-1).arguments.entityUrls[0], `/me/mailFolders/root-id/childFolders?$select=${projection}&$top=50`);
    await f.apply(children, [children.collections[1].items[0].handle], ["*", "unknown", "unknown"]);
    assert.deepEqual(fieldValue(f.binding), ["*", "unknown", "unknown", " INböx / 客戶 "]);
});

test("paged sibling proof blocks paths until complete, and later duplicate names stay disabled", async t => {
    const f = await fixture(t, { fetch: url => envelope(new URL(url, "https://graph.microsoft.com").searchParams.has("$skip") ? {
        value: [folder("second", "Inbox"), folder("case", "inbox")],
    } : { value: [folder("first", "Inbox")], "@odata.nextLink": nextLink() }) });
    await f.open();
    const first = await f.act("browse");
    assert.match(root(first).items[0].reason, /all sibling pages/);
    await assert.rejects(f.apply(first, [root(first).items[0].handle]), { code: "catalog_selection" });
    const complete = await f.act("more", { handle: root(first).more });
    assert.equal(root(complete).complete, true);
    assert.match(root(complete).items[0].reason, /Duplicate/);
    assert.equal(root(complete).items[2].reason, "");
    await f.apply(complete, [root(complete).items[2].handle]);
    assert.deepEqual(fieldValue(f.binding), ["inbox"]);
    assert.equal(f.calls.filter(c => c.toolName).length, 2);
    assert.equal(f.calls.at(-1).arguments.entityUrls[0], `${rootPath}&%24skip=50`);
});

test("all ancestor siblings must be complete, not only the selected child's siblings", async t => {
    const f = await fixture(t, { fetch: url => envelope(url.includes("/childFolders?") ?
        { value: [folder("child", "Customers", "inbox")] } :
        new URL(url, "https://graph.microsoft.com").searchParams.has("$skip") ? { value: [] } :
            { value: [folder("inbox", "Inbox", "mailbox-root", 1)], "@odata.nextLink": nextLink() }) });
    await f.open();
    const first = await f.act("browse");
    const child = await f.act("browse", { handle: root(first).items[0].handle });
    assert.match(child.collections[1].items[0].reason, /all sibling pages/);
    const complete = await f.act("more", { handle: root(first).more });
    assert.equal(complete.collections[1].items[0].reason, "");
    await f.apply(complete, [complete.collections[1].items[0].handle]);
    assert.deepEqual(fieldValue(f.binding), ["Inbox/Customers"]);
});

test("exclusion names allow ambiguous and reserved segments with the affects-every-folder warning", async t => {
    const f = await fixture(t, { fetch: () => envelope({ value: [folder("a", " A/*?[] "), folder("b", " A/*?[] ")] }) });
    await f.open("excluded_folders");
    const view = await f.act("browse");
    assert.match(view.notice, /every folder.*exact name/);
    assert.equal(root(view).items[0].reason, "");
    await f.apply(view, [root(view).items[0].handle], ["*", "manual"]);
    assert.deepEqual(fieldValue(f.binding, "excluded_folders"), ["*", "manual", " A/*?[] "]);
});

for (const name of ["a/b", "a*b", "a?b", "a[b]", ""]) {
    test(`new path picks reject unrepresentable segment ${JSON.stringify(name)}`, async t => {
        const f = await fixture(t, { fetch: () => envelope({ value: [folder("a", name)] }) });
        await f.open();
        const view = await f.act("browse");
        assert.ok(root(view).items[0].reason);
        await assert.rejects(f.apply(view, [root(view).items[0].handle]), { code: "catalog_selection" });
        assert.equal(f.store.snapshot().dirty, false);
    });
}

test("cycles and repeated IDs in different branches cannot create a new path or unbounded traversal", async t => {
    const f = await fixture(t, { fetch: url => envelope({ value: url === rootPath ?
        [folder("inbox", "Inbox", "mailbox-root", 1)] : [folder("inbox", "Cycle", "inbox", 1)] }) });
    await f.open();
    const first = await f.act("browse");
    const view = await f.act("browse", { handle: root(first).items[0].handle });
    assert.equal(view.collections[1].items[0].expandable, false);
    assert.match(view.collections[1].items[0].reason, /Cyclic/);
    await assert.rejects(f.act("browse", { handle: view.collections[1].items[0].handle }), { code: "catalog_invalid" });
    await assert.rejects(f.apply(view, [view.collections[1].items[0].handle]), { code: "catalog_selection" });
});

test("a repeated child ID under unique complete branches makes both distinct paths ambiguous", async t => {
    const f = await fixture(t, { fetch: url => envelope({ value: url === rootPath ?
        [folder("a", "Alpha", "mailbox-root", 1), folder("b", "Beta", "mailbox-root", 1)] :
        [folder("shared-child", "Customers", url.includes("/a/") ? "a" : "b")] }) });
    await f.open();
    const roots = await f.act("browse");
    const first = await f.act("browse", { handle: root(roots).items[0].handle });
    assert.equal(first.collections[1].items[0].reason, "");
    const view = await f.act("browse", { handle: root(roots).items[1].handle });
    assert.deepEqual(view.collections.map(c => c.complete), [true, true, true]);
    assert.deepEqual(view.collections.slice(1).map(c => c.items[0].value), ["Alpha/Customers", "Beta/Customers"]);
    assert.deepEqual(view.collections.slice(1).map(c => c.items[0].reason),
        ["Ambiguous ancestry. Use manual editing.", "Ambiguous ancestry. Use manual editing."]);
    await assert.rejects(f.apply(view, [view.collections[1].items[0].handle]), { code: "catalog_selection" });
    await assert.rejects(f.apply(view, [view.collections[2].items[0].handle]), { code: "catalog_selection" });
    assert.deepEqual(fieldValue(f.binding), example.mail.priority_folders);
});

test("enabled rule duplicates on later pages disable picks, while disabled duplicate names do not", async t => {
    const f = await fixture(t, { fetch: url => envelope(new URL(url, "https://graph.microsoft.com").searchParams.has("$skip") ? {
        value: [{ id: "b", displayName: "Rule", isEnabled: true }, { id: "c", displayName: "Unique", isEnabled: false }],
    } : { value: [{ id: "a", displayName: "Rule", isEnabled: true }, { id: "d", displayName: "Unique", isEnabled: true }],
        "@odata.nextLink": nextLink("50", "/me/mailFolders/inbox/messageRules", "id,displayName,isEnabled") }) });
    await f.open("priority_rule_names");
    const first = await f.act("browse");
    assert.ok(root(first).items.every(i => i.reason));
    const view = await f.act("more", { handle: root(first).more });
    assert.match(root(view).items[0].reason, /Duplicate/);
    assert.equal(root(view).items[1].reason, "");
    await f.apply(view, [root(view).items[1].handle]);
    assert.deepEqual(fieldValue(f.binding, "priority_rule_names"), ["Unique"]);
});

for (const [label, mcp, noSdk, code] of [
    ["no SDK", {}, true, "sdk_unavailable"],
    ["no fetch", { listTools: async () => ({ tools: [] }) }, false, "metadata_unavailable"],
    ["wrong fetch schema", { listTools: async () => ({ tools: [{ name: "fetch", inputSchema: {} }] }) }, false, "metadata_unavailable"],
    ["malformed tools", { listTools: async () => ({ tools: [null] }) }, false, "catalog_invalid"],
    ["no connections", { listConfigured: async () => ({ servers: [] }) }, false, "connection_unavailable"],
    ["malformed connections", { listConfigured: async () => ({ servers: [null] }) }, false, "catalog_invalid"],
]) {
    test(`mailbox feature detection fails closed: ${label}`, async t => {
        const f = await fixture(t, { mcp, noSdk });
        await assert.rejects(f.open(), { code });
        assert.equal(f.calls.filter(c => c.toolName).length, 0);
        assert.equal(f.store.snapshot().dirty, false);
    });
}

for (const [label, response, code] of [
    ["201 items despite top50", envelope({ value: Array.from({ length: 201 }, (_, n) => folder(String(n))) }), "catalog_limit"],
    ["missing ancestry", envelope({ value: [{ id: "a", displayName: "A", childFolderCount: 0 }] }), "catalog_invalid"],
    ["invalid child count", envelope({ value: [folder("a", "A", "mailbox-root", -1)] }), "catalog_invalid"],
    ["duplicate IDs", envelope({ value: [folder("a"), folder("a")] }), "catalog_invalid"],
    ["noncollection", envelope({ value: {} }), "catalog_limit"],
    ["unsupported envelope", { content: [{ type: "text", text: "not JSON" }] }, "catalog_invalid"],
    ["isError", { isError: true, structuredContent: {} }, "catalog_failed"],
    ["permission", { structuredContent: { results: [{ statusCode: 403, data: {} }] } }, "catalog_failed"],
    ["multiple fetch results", { structuredContent: { results: [] } }, "catalog_invalid"],
    ["oversize decoded JSON", envelope({ value: [], padding: "x".repeat(1024 * 1024) }), "catalog_limit"],
]) {
    test(`invalid mailbox batch is not retained and never becomes false empty: ${label}`, async t => {
        let bad = true;
        const f = await fixture(t, { fetch: () => bad ? response : envelope({ value: [folder("valid")] }) });
        await f.open();
        await assert.rejects(f.act("browse"), { code });
        assert.equal(f.calls.filter(c => c.toolName).length, 1);
        bad = false;
        const view = await f.act("browse"); // explicit user retry, not automatic
        assert.deepEqual(root(view).items.map(i => i.name), ["valid"]);
        assert.equal(f.store.snapshot().dirty, false);
    });
}

test("provider ignoring top may return exactly 200 items and standard MCP JSON text", async t => {
    const data = { value: Array.from({ length: 200 }, (_, n) => folder(String(n))) };
    const f = await fixture(t, { fetch: () => ({ content: [{ type: "text", text: JSON.stringify(envelope(data).structuredContent) }] }) });
    await f.open();
    const view = await f.act("browse");
    assert.equal(root(view).items.length, 200);
    assert.equal(root(view).complete, true);
});

for (const link of [
    "https://evil.invalid/me/mailFolders?$select=id&$top=50&$skip=50",
    nextLink().replace("/me/mailFolders", "/me/messages"),
    nextLink().replace("parentFolderId", "body"),
    `${nextLink()}&$expand=messages`,
    `${nextLink()}&$skiptoken=opaque`,
    `${nextLink()}&$skip=100`,
    nextLink().replace("top=50", "top=500"),
    nextLink().replace("skip=50", "skip=-1"),
    nextLink().replace("skip=50", `skiptoken=${"a".repeat(4097)}`),
    7,
]) {
    test(`unsafe continuation rejects the entire batch (${String(link).slice(0, 85)})`, async t => {
        const f = await fixture(t, { fetch: () => envelope({ value: [folder("a")], "@odata.nextLink": link }) });
        await f.open();
        await assert.rejects(f.act("browse"), { code: "catalog_invalid" });
        assert.equal(f.calls.filter(c => c.toolName).length, 1);
        assert.equal(f.store.snapshot().dirty, false);
    });
}

test("repeated cursors and replayed opaque continuation handles fail without losing loaded pages", async t => {
    const f = await fixture(t, { fetch: url => envelope({ value: [folder(new URL(url, "https://graph.microsoft.com").searchParams.has("$skip") ? "b" : "a")], "@odata.nextLink": nextLink() }) });
    await f.open("excluded_folders");
    const first = await f.act("browse");
    await assert.rejects(f.act("more", { handle: root(first).more }), { code: "catalog_cursor" });
    const cached = await f.act("browse");
    assert.deepEqual(root(cached).items.map(i => i.name), ["a"]);
    assert.equal(root(cached).complete, false);
});

test("empty paged collections stay incomplete and skiptoken is rebuilt for the exact collection", async t => {
    const link = `/v1.0/me/mailFolders?$select=${projection}&$top=50&$skiptoken=a%2Bb%2F%3D`;
    const f = await fixture(t, { fetch: url => envelope(new URL(url, "https://graph.microsoft.com").searchParams.has("$skiptoken") ?
        { value: [folder("a")] } : { value: [], "@odata.nextLink": link }) });
    await f.open();
    const first = await f.act("browse");
    assert.equal(root(first).complete, false);
    assert.equal(root(first).items.length, 0);
    const view = await f.act("more", { handle: root(first).more });
    assert.equal(root(view).complete, true);
    assert.equal(f.calls.at(-1).arguments.entityUrls[0], `${rootPath}&%24skiptoken=a%2Bb%2F%3D`);
    await assert.rejects(f.act("more", { handle: root(first).more }), { code: "catalog_invalid" });
});

test("catalog retains at most 2000 items and refuses fetch 11 before calling the provider", async t => {
    let page = 0;
    const f = await fixture(t, { fetch: () => {
        const n = page++;
        return envelope({ value: Array.from({ length: 200 }, (_, i) => folder(`${n}-${i}`)), "@odata.nextLink": nextLink(String((n + 1) * 200)) });
    } });
    await f.open("excluded_folders");
    let view = await f.act("browse");
    for (let n = 1; n < 10; n++) view = await f.act("more", { handle: root(view).more });
    assert.equal(root(view).items.length, 2000);
    await assert.rejects(f.act("more", { handle: root(view).more }), { code: "catalog_limit" });
    assert.equal(f.calls.filter(c => c.toolName).length, 10);
    assert.equal(root(view).complete, false);
});

test("failed attempts count toward the 100-fetch generation budget across connection changes", async t => {
    const f = await fixture(t, { fetch: () => { throw new Error("private provider details"); } });
    const { connections } = await f.open();
    for (let n = 0; n < 100; n++) await assert.rejects(f.act("browse"), { code: "catalog_failed" });
    await f.act("connect", { handle: connections.connections[1].handle });
    await assert.rejects(f.act("browse"), { code: "catalog_limit" });
    assert.equal(f.calls.filter(c => c.toolName).length, 100);
    assert.equal(f.store.snapshot().dirty, false);
});

test("depth 32 is selectable but cannot fetch level 33", async t => {
    let depth = 0;
    const f = await fixture(t, { fetch: () => {
        depth++;
        return envelope({ value: [folder(`id-${depth}`, `Level${depth}`, depth === 1 ? "mailbox-root" : `id-${depth - 1}`, 1)] });
    } });
    await f.open();
    let view = await f.act("browse");
    for (let n = 1; n < 32; n++) view = await f.act("browse", { handle: view.collections.at(-1).items[0].handle });
    const leaf = view.collections.at(-1).items[0];
    assert.equal(leaf.expandable, false);
    assert.match(leaf.childNotice, /32 levels/);
    assert.equal(leaf.value.split("/").length, 32);
    await assert.rejects(f.act("browse", { handle: leaf.handle }), { code: "catalog_invalid" });
    assert.equal(f.calls.filter(c => c.toolName).length, 32);
    await f.apply(view, [leaf.handle]);
});

test("catalog Apply consumes one intent atomically, is draft-only, and needs fresh explicit Save", async t => {
    const f = await fixture(t);
    await f.open();
    const view = await f.act("browse");
    const before = await fs.readFile(f.file, "utf8");
    const preview = await f.binding.mutate("preview", rev(f.binding));
    await f.apply(view, [root(view).items[0].handle], ["*", "unknown", "unknown"]);
    assert.equal(await fs.readFile(f.file, "utf8"), before);
    await assert.rejects(f.apply(view, [root(view).items[0].handle]), { code: "catalog_stale" });
    await assert.rejects(f.binding.mutate("save", { ...rev(f.binding), reviewedHash: preview.hash }), { code: "preview_changed" });
    const fresh = await f.binding.mutate("preview", rev(f.binding));
    await f.binding.mutate("save", { ...rev(f.binding), reviewedHash: fresh.hash });
    const saved = JSON.parse(await fs.readFile(f.file, "utf8"));
    assert.deepEqual(saved.mail.priority_folders, ["*", "unknown", "unknown", "Inbox"]);
    assert.deepEqual(saved.future, { untouched: true });
});

for (const [label, value, laterPick] of [
    ["invalid later handle", ["manual", null, null], { index: 2, handle: "invalid" }],
    ["duplicate index", ["manual", null, null], { index: 1 }],
    ["negative index", ["manual", null, null], { index: -1 }],
    ["index past the end", ["manual", null, null], { index: 3 }],
    ["noninteger index", ["manual", null, null], { index: 1.5 }],
    ["replacement of a manual value", ["manual", null, null], { index: 0 }],
]) {
    test(`catalog Apply rejects all picks atomically on ${label} and retains the valid intent`, async t => {
        const f = await fixture(t);
        await f.open();
        const view = await f.act("browse");
        const handle = root(view).items[0].handle;
        const before = f.binding.snapshot();
        const disk = await fs.readFile(f.file, "utf8");
        await assert.rejects(f.binding.mutate("edit", { ...rev(f.binding),
            edits: [{ keys: ["mail", view.field], op: "set", value }],
            catalog: { generation: view.generation, field: view.field,
                picks: [{ index: 1, handle }, { handle, ...laterPick }] },
        }), { code: "catalog_selection" });
        // Full snapshot includes draft fields, version/binding/selection revisions and hash.
        assert.deepEqual(f.binding.snapshot(), before);
        assert.equal(await fs.readFile(f.file, "utf8"), disk);
        await f.apply(view, [handle], ["manual"]);
        assert.deepEqual(fieldValue(f.binding), ["manual", "Inbox"]);
        assert.equal(await fs.readFile(f.file, "utf8"), disk);
    });
}

async function oneDriveFixture(t) {
    const config = structuredClone(example);
    config.onedrive_folder = { drive_id: "drive", item_id: "child" };
    const f = await fixture(t, { config, mcp: {
        async listTools() {
            return { tools: [
                { name: "fetch", inputSchema: { required: ["entityUrls"],
                    properties: { entityUrls: { type: "array", items: { type: "string" } } } } },
                { name: "search_paths", inputSchema: { properties: { query: { type: "string" } } } },
            ] };
        },
        async callTool(args) {
            if (args.toolName === "search_paths")
                return { structuredContent: { paths: [{ path: args.arguments.query, operations: ["fetch"] }] } };
            const url = args.arguments.entityUrls[0];
            if (url === rootPath) return envelope({ value: [folder("inbox", "Inbox")] });
            if (url.startsWith("/me/drive?")) return envelope({ id: "drive" });
            const item = id => ({ id, name: id, folder: {}, parentReference: { driveId: "drive" },
                webUrl: `https://example.invalid/${id}` });
            if (url.includes("/children?")) return envelope({ value: [item("child")] });
            return envelope(item(url.includes("/root?") ? "root" : "child"));
        },
    } });
    const drive = (action, input = {}) => f.binding.action(action, { ...rev(f.binding), ...input });
    const connections = await drive("connections");
    const roots = await drive("roots", { handle: connections.connections[0].handle });
    const children = await drive("children", { handle: roots.folders[0].handle });
    await drive("select", { handle: children.folders[0].handle });
    return { ...f, drive, connection: connections.connections[0].handle, driveRoot: roots.folders[0].handle };
}

for (const key of ["version", "bindingRevision", "selectionRevision", "hash", "dataDirectory"]) {
    test(`catalog opening base retains an immutable copy of ${key}`, () => {
        const mailbox = createMailbox();
        const opening = { version: 0, bindingRevision: "binding", selectionRevision: 0,
            hash: "original-hash", dataDirectory: "synthetic-data-base" };
        const original = { ...opening };
        const view = mailbox.open("priority_folders", opening);
        const catalog = mailbox.assert(view.generation);
        opening[key] = "changed";
        assert.doesNotThrow(() => mailbox.check(catalog, original));
        assert.throws(() => mailbox.check(catalog, opening), { code: "catalog_stale" });
        assert.doesNotThrow(() => mailbox.check(catalog, original));
    });
}

for (const action of ["connections", "roots", "children", "confirm", "refresh"]) {
    test(`retained catalog handles cannot adopt the new base after OneDrive ${action}`, async t => {
        const f = await oneDriveFixture(t);
        await f.open();
        const view = await f.act("browse");
        const opening = f.binding.snapshot();
        const handle = action === "children" ? f.driveRoot : f.connection;
        await f.drive(action, { handle, correspond: true });
        const changed = f.binding.snapshot();
        const disk = await fs.readFile(f.file, "utf8");
        assert.notEqual(changed.selectionRevision, opening.selectionRevision);
        // Deliberately submit fresh revisions with retained handles, not the stale client tuple.
        await assert.rejects(f.apply(view, [root(view).items[0].handle]), { code: "catalog_stale" });
        await assert.rejects(f.act("browse"), { code: "catalog_stale" });
        assert.deepEqual(f.binding.snapshot(), changed);
        assert.deepEqual(fieldValue(f.binding), example.mail.priority_folders);
        assert.equal(await fs.readFile(f.file, "utf8"), disk);
    });
}

test("queued catalog Apply rechecks its opening base after a OneDrive read settles", async t => {
    const f = await oneDriveFixture(t);
    await f.open();
    const view = await f.act("browse");
    const queued = deferred(), release = deferred();
    const setCatalogList = f.store.setCatalogList;
    f.store.setCatalogList = async (...args) => {
        queued.resolve();
        await release.promise;
        return setCatalogList(...args);
    };
    const rejected = assert.rejects(f.apply(view, [root(view).items[0].handle]), { code: "selection_stale" });
    await queued.promise;
    await f.drive("connections");
    const changed = f.binding.snapshot();
    const disk = await fs.readFile(f.file, "utf8");
    release.resolve();
    await rejected;
    assert.deepEqual(f.binding.snapshot(), changed);
    assert.equal(await fs.readFile(f.file, "utf8"), disk);
});

test("catalog handles cannot cross fields, generations, connections or continuation collections", async t => {
    const f = await fixture(t);
    const { connections } = await f.open();
    const view = await f.act("browse");
    await assert.rejects(f.apply(view, [root(view).items[0].handle], [], "excluded_folders"), { code: "catalog_invalid" });
    await assert.rejects(f.act("browse", { handle: "/me/messages?body=all", toolName: "fetch" }), { code: "catalog_invalid" });
    await f.act("connect", { handle: connections.connections[1].handle });
    await assert.rejects(f.apply(view, [root(view).items[0].handle]), { code: "catalog_stale" });
    const next = await f.act("browse");
    await f.act("cancel");
    await assert.rejects(f.apply(next, [root(next).items[0].handle]), { code: "catalog_stale" });
    assert.equal(f.store.snapshot().dirty, false);
});

test("catalog Cancel invalidates an already queued Apply without changing draft or revision tuple", async t => {
    const f = await fixture(t);
    await f.open();
    const view = await f.act("browse");
    const before = f.binding.snapshot();
    const editing = f.apply(view, [root(view).items[0].handle]);
    const rejected = assert.rejects(editing, { code: "catalog_stale" });
    await f.act("cancel");
    await rejected;
    assert.deepEqual(f.binding.snapshot(), before);
});

test("concurrent edits reject queued catalog Apply and never auto-rebase or consume new data", async t => {
    const f = await fixture(t);
    await f.open();
    const view = await f.act("browse");
    const expected = rev(f.binding);
    const changing = f.store.mutate("edit", { version: expected.version, edits: [{ keys: ["timezone"], op: "set", value: "UTC" }] });
    const applying = assert.rejects(f.apply(view, [root(view).items[0].handle], [], view.field, expected), { code: "draft_conflict" });
    await changing;
    await applying;
    assert.deepEqual(fieldValue(f.binding), example.mail.priority_folders);
});

test("mailbox and OneDrive share the same store lease across panels after Cancel until actual SDK settlement", async t => {
    const gate = deferred(), started = deferred();
    const f = await fixture(t, { fetch: () => { started.resolve(); return gate.promise; } });
    await f.open();
    const other = createBinding(f.store, { session: f.session });
    t.after(() => other.close());
    const lookup = f.act("browse");
    await started.promise;
    await assert.rejects(other.action("connections", rev(other)), { code: "metadata_busy" });
    await assert.rejects(f.act("connections"), { code: "metadata_busy" });
    const rejected = assert.rejects(lookup, { code: "metadata_cancelled" });
    await f.act("cancel");
    await rejected;
    await assert.rejects(other.action("connections", rev(other)), { code: "metadata_busy" });
    gate.resolve(envelope({ value: [folder("late")] }));
    await new Promise(setImmediate);
    await other.action("connections", rev(other));
    assert.equal(f.store.snapshot().dirty, false);
});

test("a OneDrive lease blocks mailbox lookups in another panel, including catalog open", async t => {
    const gate = deferred(), started = deferred();
    const f = await fixture(t);
    const other = createBinding(f.store, { session: { rpc: { mcp: { ...f.mcp,
        listConfigured() { started.resolve(); return gate.promise; },
    } } } });
    t.after(() => other.close());
    const lookup = other.action("connections", rev(other));
    await started.promise;
    await assert.rejects(f.act("open", { field: "priority_folders" }), { code: "metadata_busy" });
    const rejected = assert.rejects(lookup, { code: "metadata_cancelled" });
    await other.action("cancel", rev(other));
    await rejected;
    gate.resolve({ servers: [] });
    await new Promise(setImmediate);
    await f.open();
});

for (const kind of ["close", "timeout", "rebind", "stale"]) {
    test(`mailbox ${kind} ignores late results and retains the shared lease until settlement`, async t => {
        const gate = deferred(), started = deferred();
        let target;
        const f = await fixture(t, { timeoutMs: kind === "timeout" ? 20 : 2000, getStore: async () => target,
            fetch: () => { started.resolve(); return gate.promise; } });
        await f.open();
        const other = createBinding(f.store, { session: f.session });
        t.after(() => other.close());
        const pending = f.act("browse");
        const rejected = assert.rejects(pending, { code: kind === "timeout" ? "metadata_timeout" : kind === "stale" ? "selection_stale" : "metadata_cancelled" });
        await started.promise;
        if (kind === "close") f.binding.close();
        if (kind === "stale") {
            await f.store.mutate("edit", { version: 0, edits: [{ keys: ["timezone"], op: "set", value: "UTC" }] });
            gate.resolve(envelope({ value: [folder("late")] }));
        }
        if (kind === "rebind") {
            const second = path.join(f.directory, "second");
            await fs.mkdir(second);
            const secondFile = path.join(second, "config.json");
            await fs.writeFile(secondFile, serialize(example));
            target = await createStore(secondFile, schema);
            // Reuse the same binding so its active operation is cancelled by Use.
            const local = await f.binding.action("validate-local", { ...rev(f.binding), directory: second });
            await f.binding.action("use-local", { ...rev(f.binding), handle: local.local.handle });
            assert.equal(f.binding.file, secondFile);
        }
        if (kind !== "stale") {
            await rejected;
            await assert.rejects(other.action("connections", rev(other)), { code: "metadata_busy" });
            gate.resolve(envelope({ value: [folder("late")] }));
        } else await rejected;
        await new Promise(setImmediate);
        await other.action("connections", rev(other));
        assert.deepEqual(fieldValue(f.binding), example.mail.priority_folders);
    });
}

test("Canvas tree loads only expanded branches, supports keyboard selection, and Cancel restores opener without writes", async t => {
    const f = await fixture(t, { fetch: url => envelope({ value: url === rootPath ?
        [folder("inbox", "Inbox", "mailbox-root", 1), folder("other", "<b>Other</b>")] : [folder("customer", "Customers", "inbox")] }) });
    const { get, edit, load } = await ui(t, f);
    await edit();
    const opener = fieldControl(get, "/mail/priority_folders");
    const before = f.store.snapshot();
    await load();
    const first = get("mailbox-tree").querySelectorAll('[role="treeitem"]')[0];
    assert.equal(first.getAttribute("aria-expanded"), "false");
    assert.equal(f.calls.filter(c => c.toolName).length, 1);
    assert.ok(!get("mailbox-tree").querySelector("b"));
    await get.keydown(first, "ArrowRight").completion;
    const expandedRow = get("mailbox-tree").querySelectorAll('[role="treeitem"]')[0];
    assert.equal(expandedRow.getAttribute("aria-expanded"), "true");
    assert.equal(f.calls.filter(c => c.toolName).length, 2);
    const nodes = get("mailbox-tree").querySelectorAll('[role="treeitem"]');
    await get.keydown(nodes[0], "ArrowDown").completion;
    assert.equal(get.document.activeElement, nodes[1]);
    await get.keydown(nodes[1], " ").completion;
    assert.match(get("items-list").textContent, /Inbox\/Customers/);
    assert.deepEqual(f.store.snapshot(), before);
    await get("cancel-items").click();
    assert.equal(get("items-dialog").open, false);
    assert.equal(get.document.activeElement, opener);
    assert.deepEqual(f.store.snapshot(), before);
});

test("Canvas catalog picks bypass manual trim, preserve legacy entries, apply draft only and require explicit Save", async t => {
    const config = structuredClone(example);
    config.mail.notification_folders = ["*", "unknown", "unknown"];
    const f = await fixture(t, { config, fetch: () => envelope({ value: [folder("a", "  ÜNICODE  ")] }) });
    const { get, edit, load, requests } = await ui(t, f);
    await edit("notification_folders");
    get("item-input").value = "  manual  ";
    await get("item-input").events.input();
    await get("add-item").click();
    await load();
    await get("mailbox-tree").querySelector("input").events.change();
    assert.equal(get("save").disabled, true);
    await get("items-form").events.submit();
    assert.equal(get("items-dialog").open, false);
    assert.deepEqual(fieldValue(f.binding, "notification_folders"), ["*", "unknown", "unknown", "manual", "  ÜNICODE  "]);
    assert.deepEqual(JSON.parse(await fs.readFile(f.file, "utf8")).mail.notification_folders, config.mail.notification_folders);
    const body = requests.find(r => r.route === "/api/edit").body;
    assert.equal(body.edits[0].value.at(-1), null);
    assert.ok(!JSON.stringify(body).includes("ÜNICODE"));
    await approveSave(get);
    assert.deepEqual(JSON.parse(await fs.readFile(f.file, "utf8")).mail.notification_folders,
        ["*", "unknown", "unknown", "manual", "  ÜNICODE  "]);
});

for (const invalid of [null, { keep: true }]) {
    test(`Canvas opening and fetching does not repair stored ${JSON.stringify(invalid)} list without Replace`, async t => {
        const config = structuredClone(example);
        config.mail.excluded_folders = invalid;
        const f = await fixture(t, { config });
        const { get, edit, load } = await ui(t, f);
        await edit("excluded_folders");
        await load();
        await get("mailbox-tree").querySelector("input").events.change();
        assert.match(get("apply-items").textContent, /Replace/);
        assert.deepEqual(fieldValue(f.binding, "excluded_folders"), invalid);
        await get("items-dialog").events.cancel();
        assert.deepEqual(fieldValue(f.binding, "excluded_folders"), invalid);
        await edit("excluded_folders");
        await load();
        await get("mailbox-tree").querySelector("input").events.change();
        await get("items-form").events.submit();
        assert.deepEqual(fieldValue(f.binding, "excluded_folders"), ["Inbox"]);
    });
}

test("Canvas deadline keywords stay manual and enabled rules are a flat selectable list", async t => {
    const f = await fixture(t, { fetch: () => envelope({ value: [{ id: "rule", displayName: "Enabled", isEnabled: true }] }) });
    const { get, edit, load } = await ui(t, f);
    await edit("deadline_keywords");
    assert.equal(get("mailbox-picker").hidden, true);
    await get("cancel-items").click();
    await edit("priority_rule_names");
    await load();
    assert.equal(get("mailbox-picker").hidden, false);
    assert.equal(get("mailbox-tree").getAttribute("role"), "group");
    assert.equal(get("mailbox-tree").querySelectorAll('[role="treeitem"]').length, 0);
    await get("mailbox-tree").querySelector("input").events.change();
    await get("items-form").events.submit();
    assert.deepEqual(fieldValue(f.binding, "priority_rule_names").slice(-1), ["Enabled"]);
});

test("Canvas stale catalog input remains visible and cannot auto-rebase on a new shared revision", async t => {
    const f = await fixture(t);
    const { get, edit, load } = await ui(t, f);
    await edit();
    await load();
    await get("mailbox-tree").querySelector("input").events.change();
    await f.store.mutate("edit", { version: 0, edits: [{ keys: ["timezone"], op: "set", value: "UTC" }] });
    await get("items-form").events.submit();
    assert.match(get("items-error").textContent, /changed.*retained/);
    assert.match(get("items-list").textContent, /Inbox/);
    assert.equal(get("items-dialog").open, true);
    await get("items-form").events.submit();
    assert.deepEqual(fieldValue(f.binding), example.mail.priority_folders);
});

for (const encoding of ["structured", "text"]) {
    test(`exact 1 MiB decoded JSON is accepted, one byte over is rejected (${encoding})`, async t => {
        const data = envelope({ value: [], padding: "" }).structuredContent;
        const length = Buffer.byteLength(JSON.stringify(data));
        data.results[0].data.padding = "x".repeat(1024 * 1024 - length);
        const encode = () => encoding === "text" ? { content: [{ type: "text", text: JSON.stringify(data) }] } : { structuredContent: data };
        const f = await fixture(t, { fetch: encode });
        await f.open();
        const first = await f.act("browse");
        assert.equal(root(first).complete, true);
        await f.open();
        data.results[0].data.padding += "x";
        await assert.rejects(f.act("browse"), { code: "catalog_limit" });
        assert.equal(f.calls.filter(c => c.toolName).length, 2);
    });
}

test("a batch crossing 2000 retained items is rejected whole, leaving earlier pages incomplete", async t => {
    let page = 0;
    const f = await fixture(t, { fetch: () => {
        const n = page++;
        const count = n < 9 ? 200 : n === 9 ? 199 : 2;
        return envelope({ value: Array.from({ length: count }, (_, i) => folder(`${n}-${i}`)),
            "@odata.nextLink": nextLink(String(n + 1)) });
    } });
    await f.open("excluded_folders");
    let view = await f.act("browse");
    for (let n = 1; n < 10; n++) view = await f.act("more", { handle: root(view).more });
    assert.equal(root(view).items.length, 1999);
    await assert.rejects(f.act("more", { handle: root(view).more }), { code: "catalog_limit" });
    const cached = await f.act("browse");
    assert.equal(root(cached).items.length, 1999);
    assert.equal(root(cached).complete, false);
});

test("child parent mismatch rejects the full batch, while opaque IDs are encoded only in fixed child paths", async t => {
    let invalid = true;
    const f = await fixture(t, { fetch: url => envelope({ value: url === rootPath ?
        [folder("a/b?#", "Inbox", "mailbox-root", 1)] :
        [folder("child", "Customers", invalid ? "different-parent" : "a/b?#")] }) });
    await f.open();
    const view = await f.act("browse");
    await assert.rejects(f.act("browse", { handle: root(view).items[0].handle }), { code: "catalog_invalid" });
    invalid = false;
    const child = await f.act("browse", { handle: root(view).items[0].handle });
    assert.equal(child.collections[1].items[0].value, "Inbox/Customers");
    assert.equal(f.calls.at(-1).arguments.entityUrls[0], `/me/mailFolders/a%2Fb%3F%23/childFolders?$select=${projection}&$top=50`);
});

test("child continuations stay pinned to their collection and cannot borrow root cursors", async t => {
    const f = await fixture(t, { fetch: url => envelope(url === rootPath ?
        { value: [folder("inbox", "Inbox", "mailbox-root", 1)], "@odata.nextLink": nextLink() } :
        { value: [folder("a", "Customers", "inbox")], "@odata.nextLink": nextLink() }) });
    await f.open();
    const view = await f.act("browse");
    await assert.rejects(f.act("browse", { handle: root(view).items[0].handle }), { code: "catalog_invalid" });
    assert.equal(f.calls.filter(c => c.toolName).length, 2);
    await assert.rejects(f.act("more", { handle: root(view).items[0].handle }), { code: "catalog_invalid" });
});

test("a successful child continuation is explicitly paged and reuses loaded collections", async t => {
    const childPath = "/me/mailFolders/inbox/childFolders";
    const f = await fixture(t, { fetch: url => envelope(url === rootPath ?
        { value: [folder("inbox", "Inbox", "mailbox-root", 1)] } :
        new URL(url, "https://graph.microsoft.com").searchParams.has("$skip") ?
            { value: [folder("b", "B", "inbox")] } :
            { value: [folder("a", "A", "inbox")], "@odata.nextLink": nextLink("50", childPath) }) });
    await f.open();
    const view = await f.act("browse");
    const children = await f.act("browse", { handle: root(view).items[0].handle });
    assert.equal(children.collections[1].complete, false);
    const complete = await f.act("more", { handle: children.collections[1].more });
    assert.deepEqual(complete.collections[1].items.map(i => i.value), ["Inbox/A", "Inbox/B"]);
    assert.equal(f.calls.at(-1).arguments.entityUrls[0], `${childPath}?$select=${projection}&$top=50&%24skip=50`);
});

test("malformed rules fail closed rather than treating missing isEnabled as enabled or an empty list", async t => {
    const f = await fixture(t, { fetch: () => envelope({ value: [{ id: "a", displayName: "Unproven" }] }) });
    await f.open("priority_rule_names");
    await assert.rejects(f.act("browse"), { code: "catalog_invalid" });
    assert.deepEqual(fieldValue(f.binding, "priority_rule_names"), example.mail.priority_rule_names);
});

test("rule names are exact strings, not path segments, including an empty enabled name", async t => {
    const f = await fixture(t, { fetch: () => envelope({ value: [{ id: "a", displayName: "", isEnabled: true }] }) });
    await f.open("priority_rule_names");
    const view = await f.act("browse");
    assert.equal(root(view).items[0].reason, "");
    await f.apply(view, [root(view).items[0].handle]);
    assert.deepEqual(fieldValue(f.binding, "priority_rule_names"), [""]);
});

test("same display path from different IDs is ambiguous even below distinct branches", async t => {
    const f = await fixture(t, { fetch: url => envelope({ value: url === rootPath ?
        [folder("a", "Inbox", "mailbox-root", 1), folder("b", "Inbox", "mailbox-root", 1)] :
        [folder("child", "Customers", url.includes("/a/") ? "a" : "b")] }) });
    await f.open();
    const view = await f.act("browse");
    const a = await f.act("browse", { handle: root(view).items[0].handle });
    const b = await f.act("browse", { handle: root(view).items[1].handle });
    assert.equal(a.collections[1].items[0].value, b.collections[2].items[0].value);
    assert.ok(b.collections[1].items[0].reason);
    assert.ok(b.collections[2].items[0].reason);
    await assert.rejects(f.apply(b, [b.collections[1].items[0].handle]), { code: "catalog_selection" });
});

test("a queued catalog Apply cannot cross a connection change", async t => {
    const f = await fixture(t);
    const { connections } = await f.open();
    const view = await f.act("browse");
    const applying = assert.rejects(f.apply(view, [root(view).items[0].handle]), { code: "metadata_busy" });
    await f.act("connect", { handle: connections.connections[1].handle });
    await applying;
    assert.equal(f.store.snapshot().dirty, false);
    await assert.rejects(f.apply(view, [root(view).items[0].handle]), { code: "catalog_stale" });
});

test("stale revision tuples are rejected before catalog calls, and rebind invalidates old Apply handles", async t => {
    let target;
    const f = await fixture(t, { getStore: async () => target });
    await f.open();
    const view = await f.act("browse");
    const calls = f.calls.length;
    await assert.rejects(f.binding.mailboxAction("browse", { ...rev(f.binding), version: -1, generation: view.generation }), { code: "selection_stale" });
    await assert.rejects(f.binding.mailboxAction("browse", { ...rev(f.binding), bindingRevision: "wrong", generation: view.generation }), { code: "selection_stale" });
    await assert.rejects(f.binding.mailboxAction("browse", { ...rev(f.binding), selectionRevision: -1, generation: view.generation }), { code: "selection_stale" });
    assert.equal(f.calls.length, calls);
    const second = path.join(f.directory, "other-data");
    await fs.mkdir(second);
    const file = path.join(second, "config.json");
    await fs.writeFile(file, serialize(example));
    target = await createStore(file, schema);
    const validated = await f.binding.action("validate-local", { ...rev(f.binding), directory: second });
    await f.binding.action("use-local", { ...rev(f.binding), handle: validated.local.handle });
    await assert.rejects(f.apply(view, [root(view).items[0].handle]), { code: "catalog_stale" });
    assert.equal(target.snapshot().dirty, false);
    assert.equal(f.store.snapshot().dirty, false);
});

test("Canvas loaded branches collapse and reopen without a fetch, and keyboard moves to parent and endpoints", async t => {
    const f = await fixture(t, { fetch: url => envelope({ value: url === rootPath ?
        [folder("inbox", "Inbox", "mailbox-root", 1), folder("other", "Other")] : [folder("a", "A", "inbox")] }) });
    const { get, edit, load } = await ui(t, f);
    await edit(); await load();
    const nodes = () => get("mailbox-tree").querySelectorAll('[role="treeitem"]');
    await get.keydown(nodes()[0], "ArrowRight").completion;
    nodes()[1].focus();
    await get.keydown(nodes()[1], "ArrowLeft").completion;
    assert.equal(get.document.activeElement, nodes()[0]);
    await get.keydown(nodes()[0], "End").completion;
    assert.equal(get.document.activeElement, nodes()[2]);
    await get.keydown(nodes()[2], "Home").completion;
    assert.equal(get.document.activeElement, nodes()[0]);
    await get.keydown(nodes()[0], "ArrowLeft").completion;
    assert.equal(nodes().length, 2);
    await get.keydown(nodes()[0], "ArrowRight").completion;
    assert.equal(nodes().length, 3);
    assert.equal(f.calls.filter(c => c.toolName).length, 2);
});

test("Canvas explicit Load more enables unique picks without replacing existing entries", async t => {
    const f = await fixture(t, { fetch: url => envelope(new URL(url, "https://graph.microsoft.com").searchParams.has("$skip") ?
        { value: [folder("b", "B")] } : { value: [folder("a", "A")], "@odata.nextLink": nextLink() }) });
    const { get, edit, load } = await ui(t, f);
    await edit(); await load();
    assert.equal(get("mailbox-tree").querySelector("input").disabled, true);
    const more = get("mailbox-tree").querySelectorAll("button").find(b => b.textContent === "Load more");
    assert.ok(more);
    await more.click();
    assert.equal(get("mailbox-tree").querySelector("input").disabled, false);
    assert.equal(f.calls.filter(c => c.toolName).length, 2);
});

test("Canvas Cancel during a pending browse retains the lease, ignores late rows, and leaves disk and draft unchanged", async t => {
    const gate = deferred(), started = deferred(), cancelled = deferred();
    const f = await fixture(t, { fetch: () => { started.resolve(); return gate.promise; } });
    const { get, edit, server } = await ui(t, f);
    await edit();
    await get("mailbox-load").click();
    const before = f.store.snapshot();
    const action = server.binding.mailboxAction;
    server.binding.mailboxAction = async (name, input) => {
        const result = await action(name, input);
        if (name === "cancel") cancelled.resolve();
        return result;
    };
    const loading = get("mailbox-connections").children[0].click();
    await started.promise;
    await get.settle();
    assert.equal(get("catalog-connections-dialog").open, false);
    assert.equal(get("items-dialog").open, true);
    assert.match(get("items-dialog").textContent, /Loading/);
    assert.doesNotMatch(get("items-dialog").textContent, /No selectable items|Not loaded/);
    assert.equal(get("catalog-refresh-items").disabled, true);
    assert.equal(get("cancel-items").disabled, false);
    await get("cancel-items").click();
    await cancelled.promise;
    await loading;
    await assert.rejects(f.act("open", { field: "priority_folders" }), { code: "metadata_busy" });
    gate.resolve(envelope({ value: [folder("late", "Must not appear")] }));
    await new Promise(setImmediate);
    assert.equal(get("items-dialog").open, false);
    assert.ok(!get("mailbox-tree").textContent.includes("Must not appear"));
    assert.deepEqual(f.store.snapshot(), before);
    assert.deepEqual(JSON.parse(await fs.readFile(f.file, "utf8")).mail, example.mail);
});

test("root self-parent cycles disable path picks without a mailbox root lookup", async t => {
    const f = await fixture(t, { fetch: () => envelope({ value: [folder("a", "Cycle", "a", 1)] }) });
    await f.open();
    const view = await f.act("browse");
    assert.match(root(view).items[0].reason, /Cyclic/);
    assert.equal(root(view).items[0].expandable, false);
    assert.equal(f.calls.filter(c => c.toolName).length, 1);
    await assert.rejects(f.apply(view, [root(view).items[0].handle]), { code: "catalog_selection" });
});

test("Canvas connection changes retain visible old picks but never re-authorize their handles", async t => {
    const f = await fixture(t);
    const { get, edit, load } = await ui(t, f);
    await edit(); await load();
    await get("mailbox-tree").querySelector("input").events.change();
    await get("mailbox-load").click();
    await get("mailbox-connections").children[1].click();
    assert.match(get("items-list").textContent, /Inbox/);
    await get("items-form").events.submit();
    assert.match(get("items-error").textContent, /unavailable|ambiguous/);
    assert.equal(get("items-dialog").open, true);
    assert.equal(f.store.snapshot().dirty, false);
});

test("shared connection dialog loads asynchronously and Cancel retains manual list input", async t => {
    const gate = deferred(), started = deferred();
    const f = await fixture(t, { mcp: { listConfigured: () => { started.resolve(); return gate.promise; } } });
    const { get, edit } = await ui(t, f);
    await edit();
    get("item-input").value = "Keep this input";
    await get("item-input").events.input();
    const loading = get("mailbox-load").click();
    await started.promise;
    await get.settle();
    assert.equal(get("catalog-connections-dialog").open, true);
    assert.equal(get("items-dialog").open, false);
    assert.match(get("catalog-connections-dialog").textContent, /Loading connections/);
    assert.equal(get("catalog-refresh-connections").disabled, true);
    assert.equal(get("catalog-cancel-connections").disabled, false);
    await get("catalog-cancel-connections").click();
    await loading;
    gate.resolve({ servers: [{ name: "workiq-a", enabled: true, live: { status: "connected" } }] });
    await get.settle();
    assert.equal(get("catalog-connections-dialog").open, false);
    assert.equal(get("items-dialog").open, true);
    assert.equal(get("item-input").value, "Keep this input");
    assert.equal(get("mailbox-connections").children.length, 0);
    assert.equal(get.document.activeElement, get("mailbox-load"));
    assert.equal(f.store.snapshot().dirty, false);
});

test("shared picker refreshes connections separately and clears only metadata picks on item refresh", async t => {
    const f = await fixture(t);
    const { get, edit, requests } = await ui(t, f);
    await edit();
    get("item-input").value = "Manual item";
    await get("item-input").events.input();
    await get("add-item").click();
    await get("mailbox-load").click();
    assert.equal(f.calls.filter(call => call.kind === "configured").length, 1);
    assert.equal(f.calls.filter(call => call.toolName).length, 0);
    await get("catalog-refresh-connections").click();
    assert.equal(f.calls.filter(call => call.kind === "configured").length, 2);
    await get("mailbox-connections").children[0].click();
    assert.equal(get("items-dialog").contains(get("catalog-refresh-items")), true);
    assert.equal(get("apply-items").textContent, "Save");
    assert.ok(get("mailbox-tree").querySelector(".fui-TreeItemLayout__iconBefore svg"));
    await get("mailbox-tree").querySelector("input").click();
    assert.match(get("items-list").textContent, /Manual item.*Inbox/);
    await get("catalog-refresh-items").click();
    assert.equal(get("items-dialog").open, true);
    assert.match(get("items-list").textContent, /Manual item/);
    assert.doesNotMatch(get("items-list").textContent, /Inbox/);
    assert.equal(requests.filter(request => request.route === "/api/mailbox/browse").length, 2);
    assert.equal(f.store.snapshot().dirty, false);
    await get("apply-items").click();
    assert.deepEqual(fieldValue(f.binding), [...example.mail.priority_folders, "Manual item"]);
    assert.deepEqual(JSON.parse(await fs.readFile(f.file, "utf8")).mail.priority_folders, example.mail.priority_folders);
});

test("task-list picker replaces the scalar target with its exact observed name and never saves the file", async t => {
    const f = await fixture(t, { fetch: () => envelope({ value: [
        { id: "list-a", displayName: "  Exact task list  ", wellknownListName: "none", isOwner: true },
    ] }) });
    const { get, requests } = await ui(t, f);
    get("search").value = "/todo/target_list";
    await get("search").events.input();
    await get("field-todo-target_list-pick").click();
    assert.equal(get("catalog-connections-dialog").open, true);
    assert.equal(f.calls.filter(call => call.kind === "configured").length, 1);
    await get("mailbox-connections").children[0].click();
    assert.equal(get("mailbox-tree").getAttribute("role"), "group");
    const radio = get("mailbox-tree").querySelector('input[type="radio"]');
    assert.ok(radio);
    await radio.click();
    await get("apply-items").click();
    assert.equal(f.binding.snapshot().fields.find(field => field.pointer === "/todo/target_list").value, "  Exact task list  ");
    const intent = requests.find(request => request.route === "/api/edit").body;
    assert.equal(intent.edits[0].value, null);
    assert.equal(intent.catalog.field, "todo.target_list");
    assert.doesNotMatch(JSON.stringify(intent), /Exact task list|list-a/);
    assert.equal(JSON.parse(await fs.readFile(f.file, "utf8")).todo.target_list, example.todo.target_list);
});

test("task evidence lists use the same flat picker and preserve existing names", async t => {
    const f = await fixture(t, { fetch: () => envelope({ value: [
        { id: "list-a", displayName: "Evidence", wellknownListName: "none", isOwner: true },
    ] }) });
    const { get, load } = await ui(t, f);
    get("search").value = "/todo/evidence_lists";
    await get("search").events.input();
    await fieldControl(get, "/todo/evidence_lists").click();
    await load();
    await get("mailbox-tree").querySelector('input[type="checkbox"]').click();
    await get("apply-items").click();
    assert.deepEqual(f.binding.snapshot().fields.find(field => field.pointer === "/todo/evidence_lists").value,
        [...example.todo.evidence_lists, "Evidence"]);
    assert.deepEqual(JSON.parse(await fs.readFile(f.file, "utf8")).todo.evidence_lists, example.todo.evidence_lists);
});

test("Teams chat picker binds an opaque single selection and can restore the self-chat default", async t => {
    const f = await fixture(t, { fetch: () => envelope({ value: [
        { id: "chat-a", chatType: "group", topic: "Chat A", tenantId: example.microsoft_tenant_id, members: [] },
    ] }) });
    const { get, requests } = await ui(t, f);
    get("search").value = "/delivery/teams/destination";
    await get("search").events.input();
    assert.match(fieldControl(get, "/delivery/teams/destination").value, /Self-chat/);
    await get("field-delivery-teams-destination-chat").click();
    await get("mailbox-connections").children[0].click();
    assert.equal(get("item-input").closest("form").hidden, true);
    assert.equal(get("apply-items").disabled, true);
    await get("mailbox-tree").querySelector('input[type="radio"]').click();
    assert.equal(get("apply-items").disabled, false);
    await get("apply-items").click();
    assert.deepEqual(f.binding.snapshot().fields.find(field => field.pointer === "/delivery/teams/destination").value,
        { type: "chat", chat_id: "chat-a", display_name: "Chat A", tenant_id: example.microsoft_tenant_id });
    const intent = requests.find(request => request.route === "/api/edit").body;
    assert.equal(intent.edits[0].value, null);
    assert.equal(intent.catalog.field, "delivery.teams.chat");
    assert.doesNotMatch(JSON.stringify(intent), /chat-a|Chat A/);
    assert.equal(get.document.activeElement, get("field-delivery-teams-destination-chat"));
    await get("field-delivery-teams-destination-self").click();
    assert.equal(f.binding.snapshot().fields.find(field => field.pointer === "/delivery/teams/destination").set, false);
    assert.match(fieldControl(get, "/delivery/teams/destination").value, /Self-chat/);
    assert.equal(JSON.parse(await fs.readFile(f.file, "utf8")).delivery.teams.destination, undefined);
});

test("Teams channel picker expands an unselectable team and saves only the chosen channel into the draft", async t => {
    const f = await fixture(t, { fetch: url => envelope({ value: url.startsWith("/me/joinedTeams") ? [
        { id: "team-a", displayName: "Team A", tenantId: example.microsoft_tenant_id },
    ] : [
        { id: "channel-a", displayName: "Channel A", membershipType: "standard" },
    ] }) });
    const { get, requests } = await ui(t, f);
    get("search").value = "/delivery/teams/destination";
    await get("search").events.input();
    await get("field-delivery-teams-destination-channel").click();
    await get("mailbox-connections").children[0].click();
    assert.equal(get("mailbox-tree").querySelector('input[type="radio"]').disabled, true);
    const team = get("mailbox-tree").querySelector('[role="treeitem"]');
    assert.equal(team.getAttribute("aria-disabled"), "false");
    team.focus();
    await get.keydown(team, "ArrowRight").completion;
    await get.settle();
    assert.match(get("mailbox-tree").textContent, /Channel A/);
    await get("mailbox-tree").querySelector('input[type="radio"]:not(:disabled)').click();
    await get("apply-items").click();
    assert.deepEqual(f.binding.snapshot().fields.find(field => field.pointer === "/delivery/teams/destination").value,
        { type: "channel", team_id: "team-a", channel_id: "channel-a", display_name: "Team A / Channel A", tenant_id: example.microsoft_tenant_id });
    assert.equal(requests.find(request => request.route === "/api/edit").body.catalog.field, "delivery.teams.channel");
    assert.equal(f.calls.filter(call => call.toolName).length, 2);
    assert.equal(JSON.parse(await fs.readFile(f.file, "utf8")).delivery.teams.destination, undefined);
});

test("Teams item lookup errors stay visible and Cancel never changes the destination", async t => {
    const f = await fixture(t, { fetch: () => { throw new Error("Resource policy denied"); } });
    const { get } = await ui(t, f);
    get("search").value = "/delivery/teams/destination";
    await get("search").events.input();
    await get("field-delivery-teams-destination-chat").click();
    await get("mailbox-connections").children[0].click();
    assert.equal(get("items-dialog").open, true);
    assert.match(get("mailbox-status").textContent, /lookup failed or permission was denied.*No automatic retry/);
    assert.doesNotMatch(get("mailbox-status").textContent, /manual editing/);
    assert.equal(get("apply-items").disabled, true);
    await get("cancel-items").click();
    assert.equal(get("items-dialog").open, false);
    assert.equal(f.store.snapshot().dirty, false);
    assert.equal(f.calls.filter(call => call.toolName).length, 1);
    assert.equal(JSON.parse(await fs.readFile(f.file, "utf8")).delivery.teams.destination, undefined);
});

test("Canvas preserves invalid array entries and catalog-looking objects unless explicitly removed", async t => {
    const config = structuredClone(example);
    const entries = ["*", null, { catalogHandle: "not-an-intent", text: "keep me" }, "unknown", "unknown"];
    config.mail.priority_folders = entries;
    const f = await fixture(t, { config });
    const { get, edit, load } = await ui(t, f);
    await edit(); await load();
    get("mailbox-tree").querySelector("input").events.change();
    await get("items-form").events.submit();
    assert.deepEqual(fieldValue(f.binding), [...entries, "Inbox"]);
    assert.equal(get("save").disabled, true); // original schema errors still block Save
});
