// Imported by the existing onedrive gate. All metadata and accounts are synthetic.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createMailbox } from "../services/mailbox.mjs";
import { catalogSource, catalogSources } from "../shared/catalog-sources.mjs";
import { createBinding } from "../server/binding.mjs";
import { createStore, loadSchema, startServer } from "../server/server.mjs";
import { applyEdits, describeFields, serialize, validateConfig } from "../server/config-io.mjs";

const schema = await loadSchema();
const example = JSON.parse(await fs.readFile(new URL("../../../configuration/config.example.json", import.meta.url), "utf8"));
const envelope = data => ({ structuredContent: { results: [{ statusCode: 200, data }] } });
const roots = view => view.collections.find(c => c.handle === view.root);
const rev = binding => {
    const { version, bindingRevision, selectionRevision } = binding.snapshot();
    return { version, bindingRevision, selectionRevision };
};
async function fixture(t, fetchMetadata) {
    const directory = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "db-resource-catalog-"));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const file = path.join(directory, "config.json");
    const config = { ...structuredClone(example), unknownSynthetic: { retained: true } };
    await fs.writeFile(file, serialize(config));
    const store = await createStore(file, schema);
    const calls = [];
    const session = { rpc: { mcp: {
        async listConfigured() {
            return { servers: [{ name: "workiq-synthetic", enabled: true, live: { status: "connected" } }] };
        },
        async listTools() {
            return { tools: [{ name: "fetch", inputSchema: { required: ["entityUrls"],
                properties: { entityUrls: { type: "array", items: { type: "string" } } } } }] };
        },
        async callTool(args) {
            calls.push(args);
            return fetchMetadata(args.arguments.entityUrls[0]);
        },
    } } };
    const binding = createBinding(store, { session });
    t.after(() => binding.close());
    let generation;
    const act = async (action, input = {}) => {
        const view = await binding.mailboxAction(action, { ...rev(binding), generation, ...input });
        if (view.generation) generation = view.generation;
        return view;
    };
    const open = async field => {
        await act("open", { field });
        const connections = await act("connections");
        await act("connect", { handle: connections.connections[0].handle });
        return act("browse");
    };
    const intent = (view, handles, value = null) => ({
        ...rev(binding), edits: [{ op: "set", keys: catalogSources[view.field].keys, value }],
        catalog: { generation: view.generation, field: view.field, picks: handles.map((handle, index) => ({ index, handle })) },
    });
    const field = pointer => binding.snapshot().fields.find(f => f.pointer === pointer);
    return { file, store, binding, session, calls, act, open, intent, field };
}

test("source descriptors retain mail IDs and discriminate atomic Teams destination variants", () => {
    assert.equal(Object.keys(catalogSources).length, 8);
    assert.equal(catalogSource(["mail", "priority_folders"]).id, "priority_folders");
    assert.equal(catalogSource(["todo", "evidence_lists"]).single, false);
    assert.equal(catalogSource(["todo", "target_list"]).single, true);
    assert.equal(catalogSource(["delivery", "teams", "destination"], "chat").kind, "chats");
    assert.equal(catalogSource(["delivery", "teams", "destination"], "channel").metadataOnly, true);
    assert.equal(catalogSource(["delivery", "teams", "destination"], "untrusted"), null);
    assert.equal(catalogSource(["mail", "arbitrary"]), null);
});

test("target-list scalar picks preserve exact whitespace, remain draft-only, and consume handles", async t => {
    const f = await fixture(t, () => envelope({ value: [{ id: "list-a", displayName: "  Target  " }] }));
    const before = await fs.readFile(f.file, "utf8");
    const view = await f.open("todo.target_list");
    assert.deepEqual(f.calls, [{ serverName: "workiq-synthetic", toolName: "fetch",
        arguments: { entityUrls: ["/me/todo/lists?$select=id,displayName&$top=50"] } }]);
    assert.match(view.notice, /do not verify.*browser account/);
    const intent = f.intent(view, [roots(view).items[0].handle]);
    await f.binding.mutate("edit", intent);
    assert.equal(f.field("/todo/target_list").value, "  Target  ");
    assert.equal(await fs.readFile(f.file, "utf8"), before);
    await assert.rejects(f.binding.mutate("edit", { ...intent, ...rev(f.binding) }), { code: "catalog_stale" });
});

test("task-list sibling pagination proves exact names only after all pages", async t => {
    const f = await fixture(t, url => envelope(url.includes("$skip") || url.includes("%24skip") ?
        { value: [{ id: "b", displayName: "Target" }] } :
        { value: [{ id: "a", displayName: "Target" }],
            "@odata.nextLink": "/me/todo/lists?$select=id,displayName&$top=50&$skip=50" }));
    const first = await f.open("todo.target_list");
    assert.match(roots(first).items[0].reason, /all sibling/);
    await assert.rejects(f.binding.mutate("edit", f.intent(first, [roots(first).items[0].handle])), { code: "catalog_selection" });
    const full = await f.act("more", { handle: roots(first).more });
    assert.match(roots(full).items[0].reason, /Duplicate/);
    assert.equal(f.store.snapshot().dirty, false);
});

test("evidence lists preserve stored entries and selected metadata names", async t => {
    const f = await fixture(t, () => envelope({ value: [{ id: "list", displayName: "  Evidence  " }] }));
    const view = await f.open("todo.evidence_lists");
    const input = f.intent(view, [roots(view).items[0].handle], [null, "existing"]);
    await f.binding.mutate("edit", input);
    assert.deepEqual(f.field("/todo/evidence_lists").value, ["  Evidence  ", "existing"]);
});

test("evidence names that differ only by spacing and case cannot be picked as unique", async t => {
    const f = await fixture(t, () => envelope({ value: [
        { id: "list-a", displayName: "  Evidence  " }, { id: "list-b", displayName: "evidence" },
    ] }));
    const view = await f.open("todo.evidence_lists");
    assert.match(roots(view).items[0].reason, /Duplicate/);
    await assert.rejects(f.binding.mutate("edit", f.intent(view, [roots(view).items[0].handle], [null])), { code: "catalog_selection" });
});

test("chat labels use member metadata, not message previews; object picks are atomic leaves", async t => {
    const f = await fixture(t, () => envelope({ value: [{ id: "chat-a", topic: null, chatType: "oneOnOne",
        tenantId: "tenant-a", members: [{ displayName: "Synthetic One" }, { displayName: "Synthetic Two" }] }] }));
    const view = await f.open("delivery.teams.chat");
    assert.equal(f.calls[0].arguments.entityUrls[0], "/me/chats?$top=50&$expand=members");
    assert.equal(roots(view).items[0].name, "Synthetic One, Synthetic Two");
    await f.binding.mutate("edit", f.intent(view, [roots(view).items[0].handle]));
    assert.deepEqual(f.field("/delivery/teams/destination").value, {
        type: "chat", chat_id: "chat-a", display_name: "Synthetic One, Synthetic Two", tenant_id: "tenant-a",
    });
    assert.equal(f.binding.snapshot().fields.some(field => field.pointer === "/delivery/teams/destination/type"), false);
    await f.binding.mutate("edit", { ...rev(f.binding), edits: [{ op: "unset", keys: ["delivery", "teams", "destination"] }] });
    assert.equal(f.field("/delivery/teams/destination").set, false);
});

test("team roots expand but cannot be selected; channels resolve exact team and channel IDs", async t => {
    const f = await fixture(t, url => envelope({ value: url === "/me/joinedTeams" ?
        [{ id: "team/a", displayName: "Team A", tenantId: "tenant-a" }] :
        [{ id: "channel:a", displayName: "Channel A", membershipType: "standard" }] }));
    const first = await f.open("delivery.teams.channel");
    const team = roots(first).items[0];
    assert.equal(team.expandable, true);
    assert.match(team.reason, /Choose a channel/);
    await assert.rejects(f.binding.mutate("edit", f.intent(first, [team.handle])), { code: "catalog_selection" });
    const view = await f.act("browse", { handle: team.handle });
    const channel = view.collections[1].items[0];
    assert.equal(f.calls.at(-1).arguments.entityUrls[0], "/teams/team%2Fa/channels?$select=id,displayName,membershipType");
    await f.binding.mutate("edit", f.intent(view, [channel.handle]));
    assert.deepEqual(f.field("/delivery/teams/destination").value, {
        type: "channel", team_id: "team/a", channel_id: "channel:a", display_name: "Team A / Channel A", tenant_id: "tenant-a",
    });
    assert.equal(f.binding.snapshot().unknown.includes("/unknownSynthetic"), true);
});

test("channel metadata permission failure offers another destination, not a nonexistent manual editor", async t => {
    const f = await fixture(t, url => url === "/me/joinedTeams" ?
        envelope({ value: [{ id: "team-a", displayName: "Team", tenantId: "tenant-a" }] }) :
        { isError: true, content: [{ type: "text", text: "synthetic policy denial" }] });
    const first = await f.open("delivery.teams.channel");
    await assert.rejects(f.act("browse", { handle: roots(first).items[0].handle }), error =>
        error.code === "catalog_failed" && /Teams lookup failed.*choose another available connection or destination/.test(error.message) &&
        !/mailbox|manual editing|synthetic policy denial/i.test(error.message));
    assert.equal(f.calls.length, 2);
    assert.equal(f.store.snapshot().dirty, false);
});

test("denied Teams lookup exceptions stay sanitized and do not retry or suggest manual editing", async t => {
    const f = await fixture(t, () => { throw new Error("synthetic private service response"); });
    await assert.rejects(f.open("delivery.teams.chat"), {
        code: "catalog_failed",
        message: "Teams lookup failed or permission was denied. No retry was made; cancel and choose another available connection or destination.",
    });
    assert.equal(f.calls.length, 1);
    assert.equal(f.store.snapshot().dirty, false);
});

test("missing Teams tenant metadata blocks selection", async t => {
    const f = await fixture(t, () => envelope({ value: [{ id: "chat-a", topic: "Chat", chatType: "group", members: [] }] }));
    const view = await f.open("delivery.teams.chat");
    assert.match(roots(view).items[0].reason, /tenant metadata/);
    await assert.rejects(f.binding.mutate("edit", f.intent(view, [roots(view).items[0].handle])), { code: "catalog_selection" });
});

test("incomplete chat member expansion fails manually and retains no partial labels", async t => {
    const f = await fixture(t, () => envelope({ value: [{ id: "chat-a", topic: null, chatType: "oneOnOne",
        tenantId: "tenant-a", members: [{ displayName: "Incomplete" }], "members@odata.nextLink": "/more" }] }));
    await assert.rejects(f.open("delivery.teams.chat"), error =>
        error.code === "metadata_unavailable" && /choose another available connection or destination/.test(error.message) &&
        !/manual editing/i.test(error.message));
    const view = await f.act("connect", { handle: (await f.act("connections")).connections[0].handle });
    assert.deepEqual(roots(view).items, []);
    assert.equal(f.store.snapshot().dirty, false);
});

test("chat continuation retains only the original member expansion and page size", async t => {
    const f = await fixture(t, url => envelope(url.includes("skip") ?
        { value: [{ id: "b", topic: "Second", chatType: "group", tenantId: "tenant-a", members: [] }] } :
        { value: [{ id: "a", topic: "First", chatType: "group", tenantId: "tenant-a", members: [] }],
            "@odata.nextLink": "/me/chats?$top=50&$expand=members&$skiptoken=opaque" }));
    const first = await f.open("delivery.teams.chat");
    const complete = await f.act("more", { handle: roots(first).more });
    assert.equal(roots(complete).complete, true);
    assert.equal(roots(complete).items[1].name, "Second");
    assert.equal(f.calls[1].arguments.entityUrls[0], "/me/chats?$top=50&$expand=members&%24skiptoken=opaque");
});

test("chat cursors cannot add message-preview expansion or arbitrary projections", async t => {
    const f = await fixture(t, () => envelope({ value: [],
        "@odata.nextLink": "/me/chats?$top=50&$expand=members,lastMessagePreview&$skiptoken=opaque" }));
    await assert.rejects(f.open("delivery.teams.chat"), { code: "catalog_invalid" });
    assert.equal(f.calls.length, 1);
    assert.equal(f.store.snapshot().dirty, false);
});

test("task-list picks preserve existing invalid null entries instead of treating them as metadata intents", async t => {
    const f = await fixture(t, () => envelope({ value: [{ id: "list", displayName: "Evidence" }] }));
    const view = await f.open("todo.evidence_lists");
    const input = f.intent(view, [roots(view).items[0].handle], [null, null]);
    input.catalog.picks[0].index = 1;
    await f.binding.mutate("edit", input);
    assert.deepEqual(f.field("/todo/evidence_lists").value, [null, "Evidence"]);
    assert.ok(f.store.snapshot().errors.some(error => error.includes("/todo/evidence_lists/0")));
});

test("new-source cancellation retains the cross-panel lease until SDK settlement and ignores late rows", async t => {
    let settle;
    let entered;
    const started = new Promise(resolve => { entered = resolve; });
    const pending = new Promise(resolve => { settle = resolve; });
    const f = await fixture(t, async () => { entered(); return pending; });
    const other = createBinding(f.store, { session: f.session });
    t.after(() => other.close());
    await f.act("open", { field: "todo.target_list" });
    const connections = await f.act("connections");
    await f.act("connect", { handle: connections.connections[0].handle });
    const browse = f.act("browse");
    await started;
    const rejected = assert.rejects(browse, { code: "metadata_cancelled" });
    await f.act("cancel");
    await rejected;
    await assert.rejects(other.mailboxAction("open", { ...rev(other), field: "delivery.teams.chat" }), { code: "metadata_busy" });
    await assert.rejects(other.action("connections", rev(other)), { code: "metadata_busy" });
    settle(envelope({ value: [{ id: "late", displayName: "Late" }] }));
    // Drain settlement, not a time-based delay. The shared lease owns the SDK
    // work's completion, even though its cancelled caller already returned.
    await pending;
    await new Promise(resolve => setImmediate(resolve));
    const view = await other.mailboxAction("open", { ...rev(other), field: "delivery.teams.chat" });
    assert.deepEqual(view.collections, []);
    assert.equal(f.store.snapshot().dirty, false);
});

test("scalar catalog intents reject forged values, wrong keys and nonzero indices without consuming", async t => {
    const f = await fixture(t, () => envelope({ value: [{ id: "a", displayName: "Target" }] }));
    const view = await f.open("todo.target_list");
    const input = f.intent(view, [roots(view).items[0].handle]);
    await assert.rejects(f.binding.mutate("edit", { ...input, edits: [{ ...input.edits[0], value: "forged" }] }), { code: "catalog_invalid" });
    await assert.rejects(f.binding.mutate("edit", { ...input, edits: [{ ...input.edits[0], keys: ["todo", "evidence_lists"] }] }), { code: "catalog_invalid" });
    await assert.rejects(f.binding.mutate("edit", { ...input, catalog: { ...input.catalog, picks: [{ index: 1, handle: roots(view).items[0].handle }] } }), { code: "catalog_selection" });
    await f.binding.mutate("edit", input);
    assert.equal(f.field("/todo/target_list").value, "Target");
});

test("new catalog sources reject paths, arbitrary tool arguments and hostile continuation URLs", async t => {
    const f = await fixture(t, () => envelope({ value: [],
        "@odata.nextLink": "https://evil.invalid/me/todo/lists?$select=id,displayName&$top=50&$skip=50" }));
    await assert.rejects(f.act("open", { field: "/me/todo/lists" }), { code: "catalog_invalid" });
    await assert.rejects(f.act("open", { field: "todo.target_list", entityUrls: ["/me/messages"] }), { code: "catalog_invalid" });
    await assert.rejects(f.open("todo.target_list"), { code: "catalog_invalid" });
    assert.equal(f.calls.length, 1);
    assert.equal(f.store.snapshot().dirty, false);
});

test("cancelled generations and stale drafts reject new-source picks", async t => {
    const f = await fixture(t, () => envelope({ value: [{ id: "a", displayName: "Target" }] }));
    const view = await f.open("todo.target_list");
    const input = f.intent(view, [roots(view).items[0].handle]);
    await f.act("cancel");
    await assert.rejects(f.binding.mutate("edit", input), { code: "catalog_stale" });
    const fresh = await f.open("todo.target_list");
    const old = f.intent(fresh, [roots(fresh).items[0].handle]);
    await f.binding.mutate("edit", { ...rev(f.binding), edits: [{ op: "set", keys: ["todo", "target_list"], value: "Manual" }] });
    await assert.rejects(f.binding.mutate("edit", old), { code: "selection_stale" });
    assert.equal(f.field("/todo/target_list").value, "Manual");
});

test("destination schema validates both strict variants and normal edits can unset the atomic leaf", () => {
    const set = value => applyEdits(example, [{ op: "set", keys: ["delivery", "teams", "destination"], value }], schema);
    const valid = set({ type: "channel", team_id: "team", channel_id: "channel" });
    assert.deepEqual(validateConfig(valid, schema).errors, []);
    assert.ok(validateConfig(set({ type: "channel", chat_id: "chat" }), schema).errors.length);
    assert.ok(validateConfig(set({ type: "chat", chat_id: "chat", team_id: "team" }), schema).errors.length);
    assert.ok(validateConfig(set(null), schema).errors.length);
    assert.equal(describeFields(valid, schema).filter(f => f.pointer.startsWith("/delivery/teams/destination")).length, 1);
    const unset = applyEdits(valid, [{ op: "unset", keys: ["delivery", "teams", "destination"] }], schema);
    assert.equal(Object.hasOwn(unset.delivery.teams, "destination"), false);
});

test("existing mailbox HTTP routes atomically accept scalar catalog intents and start without tenant calls", async t => {
    const f = await fixture(t, () => envelope({ value: [{ id: "a", displayName: "Target" }] }));
    const server = await startServer(f.store, { session: f.session });
    t.after(() => server.close());
    assert.equal(f.calls.length, 0);
    let generation;
    const post = async (route, input = {}) => {
        const response = await fetch(server.origin + route, { method: "POST",
            headers: { Authorization: `Bearer ${server.token}`, "Content-Type": "application/json" },
            body: JSON.stringify({ ...rev(server.binding), generation, ...input }) });
        assert.equal(response.status, 200);
        const view = await response.json();
        if (view.generation) generation = view.generation;
        return view;
    };
    await post("/api/mailbox/open", { field: "todo.target_list" });
    const connections = await post("/api/mailbox/connections");
    await post("/api/mailbox/connect", { handle: connections.connections[0].handle });
    const view = await post("/api/mailbox/browse");
    await post("/api/edit", { edits: [{ op: "set", keys: ["todo", "target_list"], value: null }],
        catalog: { generation, field: "todo.target_list", picks: [{ index: 0, handle: roots(view).items[0].handle }] } });
    assert.equal(server.binding.snapshot().fields.find(f => f.pointer === "/todo/target_list").value, "Target");
});

test("unknown source IDs are rejected without SDK access", () => {
    const catalog = createMailbox();
    assert.throws(() => catalog.open("toString", {}), { code: "catalog_invalid" });
});
