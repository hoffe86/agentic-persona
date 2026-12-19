import { test } from "node:test";
import { domAssert as assert } from "./ui-harness.mjs";
import fs from "node:fs/promises";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { canvasUi, fieldControl, approveSave, toolbarAction } from "./ui-harness.mjs";
import {
    applyEdits, describeFields, diffLines, readConfig, resolveConfigPath,
    saveConfig, serialize, unknownPointers, validateConfig,
} from "../server/config-io.mjs";
import { dataFolder, resolveDataConfig } from "../server/data-location.mjs";
import { createStore, loadSchema, startServer } from "../server/server.mjs";
import { readHostTheme } from "../ui/theme.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const extensionDir = path.resolve(here, "..");
const pluginRoot = path.resolve(extensionDir, "../..");
const example = JSON.parse(await fs.readFile(path.join(pluginRoot, "configuration", "config.example.json"), "utf8"));
const schema = await loadSchema();
const requiredEdits = describeFields(example, schema).filter(field => field.required)
    .map(({ keys, value }) => ({ op: "set", keys, value }));

async function tempData(t, content) {
    const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "db-config-"));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const file = path.join(dir, "config.json");
    if (content !== undefined) await fs.writeFile(file, typeof content === "string" ? content : serialize(content));
    return { dir, file };
}

test("manifest declares exactly the canvas and read-only actions the entry registers", async () => {
    const manifest = JSON.parse(await fs.readFile(path.join(extensionDir, "extension.json"), "utf8"));
    assert.equal(manifest.version, 1);
    assert.equal(manifest.initialization, "module");
    assert.deepEqual(Object.keys(manifest).sort(), ["canvases", "initialization", "version"]);
    const [canvas] = manifest.canvases;
    assert.equal(canvas.id, "daily-briefing-config");
    assert.deepEqual(canvas.actions.map((a) => a.name), ["status", "validate"]);
    assert.equal(canvas.inputSchema.type, "object");
    assert.deepEqual(canvas.inputSchema.required ?? [], []);
    assert.deepEqual(canvas.inputSchema.properties, {});
    assert.equal(canvas.inputSchema.additionalProperties, false);
    const entry = await fs.readFile(path.join(extensionDir, "extension.mjs"), "utf8");
    assert.match(entry, /\.\.\.declaration/);
    assert.match(entry, /canvases:\s*\{\s*definitions:/);
    for (const name of await fs.readdir(extensionDir)) {
        if (!/\.(mjs|js)$/.test(name)) continue;
        assert.doesNotMatch(await fs.readFile(path.join(extensionDir, name), "utf8"), /console\.(log|info|debug)/, name);
    }
});

const nativeData = ["win32", "darwin"].includes(process.platform);
test("registered canvas ignores a stale DATA variable and requires a supported platform",
    t => checkCanvasBinding(t, true));
if (nativeData)
    test("registered canvas opens with empty input, keeps its draft and creates DATA only on approved Save",
        t => checkCanvasBinding(t, false));

async function checkCanvasBinding(t, staleVariable) {
    const { dir } = await tempData(t);
    const base = process.platform === "win32" ? "LOCALAPPDATA" : "HOME";
    const previous = { [base]: process.env[base], DAILY_BRIEFING_DATA: process.env.DAILY_BRIEFING_DATA };
    const data = path.join(dir, process.platform === "win32" ? "Daily Briefing" : "Library/Application Support/Daily Briefing");
    process.env[base] = dir;
    if (staleVariable) process.env.DAILY_BRIEFING_DATA = path.join(dir, "ignored");
    else delete process.env.DAILY_BRIEFING_DATA;
    t.after(() => {
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    });

    // Only the host SDK is synthetic. Exercise the shipped registration and its loopback server.
    const sdk = `data:text/javascript,${encodeURIComponent(`
        export let canvas;
        export const createCanvas = definition => definition;
        export function joinSession({ canvases }) { [canvas] = canvases.definitions; }
        export class CanvasError extends Error { constructor(code, message) { super(message); this.code = code; } }
    `)}`;
    const hook = registerHooks({
        resolve(name, context, next) {
            return name === "@microsoft/copilot-sdk/extension" ? { url: sdk, shortCircuit: true } : next(name, context);
        },
    });
    try { await import("../extension.mjs"); }
    finally { hook.deregister(); }
    const { canvas } = await import(sdk);
    const ctx = { instanceId: "synthetic", session: {} };
    t.after(() => canvas.onClose(ctx));
    if (!nativeData) {
        await assert.rejects(canvas.open(ctx, {}), { code: "data_unavailable" });
        assert.equal(process.env.DAILY_BRIEFING_DATA, path.join(dir, "ignored"));
        assert.deepEqual(await fs.readdir(dir), []);
        return;
    }
    const opened = await canvas.open(ctx, {});
    assert.equal(opened.status, "New file");
    const { origin, hash } = new URL(opened.url);
    const request = (route, init) => fetch(`${origin}${route}`, {
        ...init, headers: { ...init?.headers, Authorization: `Bearer ${hash.slice(1)}` },
    });
    const state = await (await request("/api/state")).json();
    assert.equal(state.dataDirectory, data);
    assert.equal(Object.hasOwn(state, "dataSource"), false);
    const { bindingRevision, selectionRevision, version } = state;
    const edit = await request("/api/edit", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bindingRevision, selectionRevision, version, edits: requiredEdits }),
    });
    assert.equal((await edit.json()).dirty, true);
    process.env[base] = path.join(dir, "other");
    assert.ok((await canvas.open(ctx, {})).url === opened.url);
    const get = await canvasUi(request);
    assert.equal(get("data-location").textContent, `Data folder: ${data}`);
    assert.equal(fieldControl(get, "/timezone").value, example.timezone);
    await get("save").click();
    assert.equal(get("confirm-save").disabled, true);
    assert.deepEqual(await fs.readdir(dir), []);
    await get("reviewed").click();
    await get("confirm-save").click();
    await t.waitFor(() => assert.match(get("messages").textContent, /^Saved\./));
    assert.deepEqual(await fs.readdir(dir), [path.relative(dir, data).split(path.sep)[0]]);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(data, "config.json"), "utf8")), applyEdits({}, requiredEdits, schema));
    const status = canvas.actions.find(action => action.name === "status").handler;
    assert.equal((await status(ctx)).dirty, false);
    await canvas.onClose(ctx);
    await assert.rejects(status(ctx), { code: "not_open" });
    assert.equal(process.env.DAILY_BRIEFING_DATA, staleVariable ? path.join(dir, "ignored") : undefined);
}

test("example config validates and field model covers every supported setting", () => {
    assert.deepEqual(validateConfig(example, schema), { errors: [], warnings: [] });
    const fields = describeFields({}, schema);
    assert.equal(fields.length, 40);
    assert.equal(fields.find(field => field.pointer === "/delivery/teams/destination").type, "object");
    assert.equal(fields.some(field => field.pointer.startsWith("/delivery/teams/destination/")), false);
    const blocked = fields.find((f) => f.pointer === "/scope/blocked_domains");
    assert.equal(blocked.set, false);
    assert.equal(blocked.hasDefault, true);
    assert.deepEqual(blocked.default, []);
    assert.equal(fields.find((f) => f.pointer === "/mode").required, true);
    assert.equal(fields.find((f) => f.pointer === "/podcast/speech/region").required, false);
});

test("optional evidence aliases are editable, preserved and validated as string arrays", async (t) => {
    const { file } = await tempData(t, example);
    const store = await createStore(file, schema);
    const aliases = JSON.parse('{"Flagged email":["Flagged Emails","Gekennzeichnete E-Mail"],"__proto__":[]}');
    const state = store.snapshot();
    const edited = await store.mutate("edit", { version: state.version,
        edits: [{ op: "set", keys: ["todo", "evidence_list_aliases"], value: aliases }] });
    const field = edited.fields.find((f) => f.pointer === "/todo/evidence_list_aliases");
    assert.equal(field.type, "object");
    assert.equal(field.required, false);
    assert.deepEqual(field.value, aliases);
    assert.deepEqual(edited.errors, []);
    assert.deepEqual(edited.warnings, []);
    const preview = await store.mutate("preview", { version: edited.version });
    await store.mutate("save", { version: preview.version, reviewedHash: preview.hash });
    assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")).todo.evidence_list_aliases, aliases);
    const legacy = structuredClone(example);
    delete legacy.todo.evidence_list_aliases;
    assert.deepEqual(validateConfig(legacy, schema), { errors: [], warnings: [] });
    for (const invalid of [null, [], "bad", { " ": ["alias"] }, { List: "alias" }, { List: [1] }, { List: [" "] }]) {
        const config = structuredClone(example);
        config.todo.evidence_list_aliases = invalid;
        assert.ok(validateConfig(config, schema).errors.some((e) => e.startsWith("/todo/evidence_list_aliases")));
    }
});

test("object editor submits alias JSON and rejects malformed JSON without retaining a save preview", async () => {
    const fields = describeFields(example, schema).filter((f) => f.pointer === "/todo/evidence_list_aliases");
    const state = { fields, errors: [], warnings: [], unknown: [], exists: true, dirty: true, hash: "synthetic", version: 0 };
    const edits = [];
    const get = await canvasUi(async (route, options) => {
            if (route === "/api/edit") edits.push(JSON.parse(options.body));
            const data = route === "/api/preview" ? { ...state, diff: [{ kind: "add", text: "synthetic" }] } : state;
            return { ok: true, json: async () => data };
    });
    const area = fieldControl(get, "/todo/evidence_list_aliases");
    assert.deepEqual(JSON.parse(area.value), example.todo.evidence_list_aliases);
    area.value = '{"Flagged email":["Flagged Emails"]}';
    await area.events.change();
    assert.deepEqual(edits[0].edits[0].value, { "Flagged email": ["Flagged Emails"] });
    await previewDiff(get);
    assert.equal(get("save").disabled, false);
    await get("save").click();
    get("reviewed").checked = true;
    get("reviewed").events.change();
    assert.equal(get("confirm-save").disabled, false);
    area.value = "{ invalid JSON";
    area.events.change();
    assert.equal(edits.length, 1);
    assert.equal(get("save").disabled, true);
    assert.equal(get("confirm-save").disabled, true);
    assert.equal(get("diff").hidden, true);
    await get.settle();
    assert.match(get("messages").textContent, /valid JSON object/);
});

test("validation messages are value-free and unknown properties are warnings", () => {
    const secretish = structuredClone(example);
    secretish.timezone = 12345;
    secretish.mode = "do-not-echo-this-value";
    secretish.extra_private = "do-not-echo-this-either";
    const { errors, warnings } = validateConfig(secretish, schema);
    assert.ok(errors.some((e) => e.startsWith("/timezone")));
    assert.ok(errors.some((e) => e.startsWith("/mode")));
    assert.deepEqual(warnings, ["/extra_private: unknown property (preserved, not supported)"]);
    assert.doesNotMatch(JSON.stringify({ errors, warnings }), /do-not-echo|12345/);
    const missing = structuredClone(example);
    delete missing.scan;
    assert.ok(validateConfig(missing, schema).errors.includes("/scan: required"));
});

test("edits preserve unknown properties and can omit defaults", () => {
    const base = { ...structuredClone(example), custom: { keep: true }, scope: { ...example.scope, future: 1 } };
    const next = applyEdits(base, [
        { op: "set", keys: ["delivery", "teams", "enabled"], value: true },
        { op: "unset", keys: ["scope", "blocked_domains"] },
    ], schema);
    assert.deepEqual(next.custom, { keep: true });
    assert.equal(next.scope.future, 1);
    assert.equal(next.delivery.teams.enabled, true);
    assert.equal("blocked_domains" in next.scope, false);
    assert.notEqual(base.delivery?.teams?.enabled, true);
    assert.deepEqual(unknownPointers(next, schema).sort(), ["/custom", "/scope/future"]);
    assert.throws(() => applyEdits(base, [{ op: "set", keys: ["custom"], value: 1 }], schema), /supported settings/);
    assert.throws(() => applyEdits(base, [{ op: "set", keys: ["__proto__", "x"], value: 1 }], schema), /supported settings/);
});

test("path guard requires an absolute config.json outside the plugin", async (t) => {
    const { dir, file } = await tempData(t, example);
    assert.equal(await resolveConfigPath(file, pluginRoot), await fs.realpath(file));
    await assert.rejects(resolveConfigPath("config.json", pluginRoot), /absolute/);
    await assert.rejects(resolveConfigPath(path.join(dir, "other.json"), pluginRoot), /config\.json/);
    await assert.rejects(resolveConfigPath("\\\\server\\share\\config.json", pluginRoot), /UNC/);
    await assert.rejects(resolveConfigPath(path.join(dir, "missing", "config.json"), pluginRoot), /does not exist/);
    await assert.rejects(resolveConfigPath(path.join(pluginRoot, "configuration", "config.json"), pluginRoot), /DATA/);
});

test("Windows and macOS use only their standard DATA folders", () => {
    const env = { LOCALAPPDATA: "D:\\Profiles\\Synthetic\\AppData\\Local" };
    assert.equal(dataFolder({ env, platform: "win32" }), "D:\\Profiles\\Synthetic\\AppData\\Local\\Daily Briefing");
    assert.equal(dataFolder({ platform: "darwin", home: "/Volumes/Home/synthetic", env: { DAILY_BRIEFING_DATA: "/other" } }),
        "/Volumes/Home/synthetic/Library/Application Support/Daily Briefing");
});

test("Windows rejects surrounding whitespace without changing the DATA destination", () => {
    for (const base of [" D:\\Local", "D:\\Local "]) {
        assert.throws(() => dataFolder({ platform: "win32", env: { LOCALAPPDATA: base } }), { code: "path_invalid" });
    }
});

test("macOS rejects invalid home directories before normalization can change the destination", () => {
    assert.throws(() => dataFolder({ platform: "darwin", home: "   " }), { code: "data_unavailable" });
    assert.throws(() => dataFolder({ platform: "darwin", home: " /Volumes/Home/synthetic" }), { code: "path_invalid" });
    assert.throws(() => dataFolder({ platform: "darwin", home: " relative" }), { code: "path_invalid" });
});

test("a stale DATA variable cannot replace an unavailable standard folder", () => {
    const env = { DAILY_BRIEFING_DATA: "D:\\Old" };
    assert.throws(() => dataFolder({ env, platform: "win32" }),
        { code: "data_unavailable", message: /LOCALAPPDATA/ });
    assert.throws(() => dataFolder({ env: { ...env, LOCALAPPDATA: "  " }, platform: "win32" }),
        { code: "data_unavailable", message: /LOCALAPPDATA/ });
    assert.throws(() => dataFolder({ env, platform: "darwin", home: "" }), { code: "data_unavailable" });
    assert.throws(() => dataFolder({ env: { DAILY_BRIEFING_DATA: "/other" }, platform: "linux" }),
        { code: "data_unavailable", message: /no standard DATA folder/ });
});

function standardProfile(base) {
    return process.platform === "win32" ? { env: { LOCALAPPDATA: base } } : { env: {}, platform: "darwin", home: base };
}

test("an invalid standard folder fails without creating anything", async t => {
    const { dir, file } = await tempData(t, example);
    for (const base of ["relative", "D:", file, path.join(file, "nested"), `${dir}${path.sep}..`, "//server/share",
        path.join(pluginRoot, "configuration")]) {
        await assert.rejects(resolveDataConfig(pluginRoot, standardProfile(base)), { code: "path_invalid" });
    }
    await assert.rejects(resolveDataConfig(dir, standardProfile(dir)), /inside the plugin/);
    assert.deepEqual(await fs.readdir(dir), ["config.json"]);
});

test("an existing config elsewhere is ignored even when the old variable points to it", async t => {
    const { dir, file } = await tempData(t, example);
    const profile = standardProfile(dir);
    profile.env.DAILY_BRIEFING_DATA = dir;
    const expected = path.join(dir, process.platform === "win32" ? "Daily Briefing" : "Library/Application Support/Daily Briefing", "config.json");
    assert.equal(await resolveDataConfig(pluginRoot, profile), expected);
    assert.deepEqual(await fs.readdir(dir), ["config.json"]);
    assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), example);
});

test("quoted, blank and invalid stale values do not affect standard DATA", async t => {
    const { dir, file } = await tempData(t, example);
    const profile = standardProfile(dir);
    const expected = await resolveDataConfig(pluginRoot, profile);
    for (const value of [` "${dir}" `, "  ", "relative", "'  '", file, "//server/share", pluginRoot]) {
        profile.env.DAILY_BRIEFING_DATA = value;
        assert.equal(await resolveDataConfig(pluginRoot, profile), expected);
    }
    assert.deepEqual(await fs.readdir(dir), ["config.json"]);
});

test("DATA cannot cross a redirected ancestor at open or before first Save", async (t) => {
    const { dir } = await tempData(t);
    const alias = path.join(dir, "alias");
    const target = path.join(dir, "target");
    const options = standardProfile(path.join(alias, "nested"));
    const file = await resolveDataConfig(pluginRoot, options);
    await fs.mkdir(target);
    await fs.symlink(target, alias, process.platform === "win32" ? "junction" : "dir");
    await assert.rejects(resolveDataConfig(pluginRoot, options), { code: "path_invalid" });
    await assert.rejects(saveConfig(file, serialize(example), null), { code: "path_invalid" });
    assert.deepEqual(await fs.readdir(target), []);
});

test("a worktree .git file blocks missing DATA at open and before first Save", async t => {
    const { dir } = await tempData(t);
    const options = standardProfile(path.join(dir, "nested"));
    const file = await resolveDataConfig(pluginRoot, options);
    await fs.writeFile(path.join(dir, ".git"), "gitdir: elsewhere");
    await assert.rejects(resolveDataConfig(pluginRoot, options), { code: "path_invalid", message: /Git/ });
    await assert.rejects(saveConfig(file, serialize(example), null), { code: "path_invalid" });
    assert.deepEqual(await fs.readdir(dir), [".git"]);
});

test("a Git checkout in DATA blocks opening and replacing a loaded config before backup", async t => {
    const { dir, file } = await tempData(t, example);
    const { revision } = await readConfig(file);
    await fs.mkdir(path.join(dir, ".git"));
    await assert.rejects(resolveConfigPath(file, pluginRoot), /Git/);
    await assert.rejects(saveConfig(file, "{}", revision), { code: "path_invalid" });
    assert.deepEqual(await fs.readdir(dir).then(names => names.sort()), [".git", "config.json"]);
    assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), example);
});

test("status and Reload reject a new Git ancestor without replacing the pinned draft", async t => {
    const { dir } = await tempData(t);
    const file = path.join(dir, "DATA", "config.json");
    const store = await createStore(file, schema);
    const draft = await store.mutate("edit", { version: 0, edits: requiredEdits });
    const marker = path.join(dir, ".git");
    await fs.mkdir(path.dirname(file));
    await fs.writeFile(file, serialize(example));
    await fs.writeFile(marker, "gitdir: elsewhere");

    await assert.rejects(store.status(), { code: "path_invalid", message: /Git/ });
    await assert.rejects(store.mutate("discard", { version: draft.version }), { code: "path_invalid", message: /Git/ });
    assert.deepEqual(store.snapshot(), draft);

    await fs.unlink(marker);
    assert.equal((await store.status()).stale, true);
    const reloaded = await store.mutate("discard", { version: draft.version });
    assert.equal(reloaded.file, file);
    assert.equal(reloaded.text, serialize(example));
    assert.equal(reloaded.dirty, false);
});

test("Reload rejects a non-file that appeared at the pinned config path", async t => {
    const { file } = await tempData(t);
    const store = await createStore(file, schema);
    await fs.mkdir(file);
    await assert.rejects(store.mutate("discard", { version: 0 }), { code: "path_invalid", message: /regular file/ });
});

test("Save creates a missing DATA folder only when writing a new config", async (t) => {
    const { dir } = await tempData(t);
    const file = path.join(await fs.realpath(dir), "nested", "Daily Briefing", "config.json");
    assert.equal((await readConfig(file)).exists, false);
    assert.deepEqual(await fs.readdir(dir), []);
    await saveConfig(file, serialize(example), null);
    assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), example);
    await assert.rejects(saveConfig(path.join(dir, "gone", "config.json"), serialize(example), { hash: "x", mtimeMs: 0 }), { code: "stale" });
    await assert.rejects(fs.stat(path.join(dir, "gone")), { code: "ENOENT" });
});

test("two independent first Saves publish one complete config and reject the loser as stale", async t => {
    const { dir, file } = await tempData(t);
    const texts = [serialize(example), serialize({ ...example, timezone: "UTC" })];
    const results = await Promise.allSettled(texts.map(text => saveConfig(file, text, null)));
    const winner = results.findIndex(result => result.status === "fulfilled");
    assert.notEqual(winner, -1);
    const loser = results[1 - winner];
    assert.equal(loser.status, "rejected");
    assert.equal(loser.reason.code, "stale");
    assert.equal(loser.reason.status, 409);
    assert.equal(await fs.readFile(file, "utf8"), texts[winner]);
    assert.deepEqual(await fs.readdir(dir), ["config.json"]);
});

function mockFileOperation(t, method, implementation) {
    const stub = t.mock.method(fs, method, implementation);
    syncBuiltinESMExports();
    t.after(() => { stub.mock.restore(); syncBuiltinESMExports(); });
    return stub;
}

const failWith = code => async () => { throw Object.assign(new Error("synthetic"), { code }); };

test("first Save rejects a config.json created between validation and publication", async t => {
    const { dir, file } = await tempData(t);
    const winner = serialize({ ...example, timezone: "UTC" });
    const link = fs.link;
    mockFileOperation(t, "link", async (temporary, destination) => {
        await fs.writeFile(file, winner, { flag: "wx" });
        return link(temporary, destination);
    });
    await assert.rejects(saveConfig(file, serialize(example), null), { code: "stale", status: 409 });
    assert.equal(await fs.readFile(file, "utf8"), winner);
    assert.deepEqual(await fs.readdir(dir), ["config.json"]);
});

async function assertFirstSaveFails(t, expected) {
    const { dir, file } = await tempData(t);
    const store = await createStore(file, schema);
    const { version } = await store.mutate("edit", { version: 0, edits: requiredEdits });
    const { hash, text } = await store.mutate("preview", { version });
    await assert.rejects(store.mutate("save", { version, reviewedHash: hash }), expected);
    assert.equal(store.snapshot().dirty, true);
    assert.equal(store.snapshot().text, text);
    assert.deepEqual(await fs.readdir(dir), []);
}

for (const step of ["sync", "close"]) {
    test(`first Save waits for ${step} before publishing and retains the draft on failure`, async t => {
        const open = fs.open;
        let failure;
        mockFileOperation(t, "open", async (...args) => {
            const handle = await open(...args);
            const finish = handle[step].bind(handle);
            failure = t.mock.method(handle, step, async () => {
                await finish();
                throw new Error(`synthetic ${step} failure`);
            });
            return handle;
        });
        const publish = mockFileOperation(t, "link", fs.link);
        await assertFirstSaveFails(t, { code: "write_failed" });
        assert.equal(failure.mock.callCount(), 1);
        assert.equal(publish.mock.callCount(), 0);
    });
}

test("unsupported exclusive creation keeps the reviewed draft without publishing partial JSON", async t => {
    mockFileOperation(t, "link", failWith("ENOTSUP"));
    await assertFirstSaveFails(t, { code: "write_failed", message: /manual/i });
});

test("cleanup failure after exclusive creation warns without turning a committed Save into a retry", async t => {
    const { file, api } = await withServer(t);
    const edit = await api("/api/edit", { method: "POST", body: { version: 0, edits: requiredEdits } });
    const { text } = await edit.json();
    const saves = [];
    const get = await canvasUi(async (route, { method, body }) => {
        const response = await api(route, { method, body: body && JSON.parse(body) });
        if (route === "/api/save") saves.push(await response.clone().json());
        return response;
    });
    mockFileOperation(t, "unlink", failWith("EPERM"));
    await approveSave(get);
    await t.waitFor(() => assert.match(get("messages").textContent, /^Saved\./));
    assert.match(get("messages").textContent, /temporary file/);
    assert.equal(get("save").disabled, true);
    assert.equal(saves.length, 1);
    const [saved] = saves;
    assert.equal(saved.dirty, false);
    assert.match(saved.warnings.join(" "), /temporary file/);
    assert.equal(await fs.readFile(file, "utf8"), text);
});

test("trimmed quoted config paths retain empty, relative, UNC and plugin-path rejection", async () => {
    await assert.rejects(resolveConfigPath('  "   "  ', pluginRoot), { code: "path_invalid" });
    await assert.rejects(resolveConfigPath('  "config.json"  ', pluginRoot), { code: "path_invalid" });
    await assert.rejects(resolveConfigPath('  "\\\\server\\share\\config.json"  ', pluginRoot), /UNC/);
    await assert.rejects(resolveConfigPath(`  "${path.join(pluginRoot, "configuration", "config.json")}"  `, pluginRoot), /DATA/);
    await assert.rejects(resolveConfigPath(`  "${path.join(pluginRoot, "configuration", "other.json")}"  `, pluginRoot), /config\.json/);
    await assert.rejects(resolveConfigPath(null, pluginRoot), { code: "path_invalid" });
});

test("save writes atomically with a backup and refuses stale files", async (t) => {
    const { dir, file } = await tempData(t, example);
    const loaded = await readConfig(file);
    const changed = { ...example, timezone: "UTC" };
    const saved = await saveConfig(file, serialize(changed), loaded.revision, new Date("2026-01-02T03:04:05Z"));
    assert.equal(saved.backup, "config.json.bak-2026-01-02T03-04-05-000Z");
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, saved.backup), "utf8")), example);
    assert.equal(JSON.parse(await fs.readFile(file, "utf8")).timezone, "UTC");
    await assert.rejects(saveConfig(file, serialize(example), loaded.revision), /changed on disk/);
    assert.deepEqual((await fs.readdir(dir)).filter((n) => n.endsWith(".tmp")), []);
});

test("diff marks added and removed lines", () => {
    const lines = diffLines("a\nb\n", "a\nc\n");
    assert.deepEqual(lines.filter((l) => l.kind !== "same").map((l) => `${l.kind}:${l.text}`).sort(), ["add:c", "remove:b"]);
});

test("differently formatted but unchanged files are not reported as dirty", async (t) => {
    const { file } = await tempData(t, JSON.stringify(example));
    const store = await createStore(file, schema);
    assert.equal(store.snapshot().dirty, false);
    assert.equal((await store.status()).dirty, false);
});

test("unparseable files are reported without content and never overwritten", async (t) => {
    const { file } = await tempData(t, "{ \"mode\": \"secret-ish\", ");
    const store = await createStore(file, schema);
    const state = store.snapshot();
    assert.match(state.parseError, /Not valid JSON/);
    assert.doesNotMatch(JSON.stringify(state), /secret-ish/);
    await assert.rejects(store.mutate("save", { version: state.version, reviewedHash: state.hash }), /Nothing valid/);
});

async function withServer(t, content) {
    const { dir, file } = await tempData(t, content);
    const store = await createStore(file, schema);
    const server = await startServer(store);
    t.after(() => server.close());
    const api = (route, { method = "GET", body, headers = {} } = {}) => fetch(`${server.origin}${route}`, {
        method,
        headers: { Authorization: `Bearer ${server.token}`, ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
        body: body ? JSON.stringify({ bindingRevision: server.binding.snapshot().bindingRevision,
            selectionRevision: server.binding.snapshot().selectionRevision, ...body }) : undefined,
    });
    return { dir, file, server, api };
}

test("server enforces token, origin, content type and security headers", async (t) => {
    const { server, api } = await withServer(t, example);
    assert.ok(server.url.startsWith("http://127.0.0.1:"));
    const page = await fetch(`${server.origin}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-security-policy"), /default-src 'none'/);
    assert.equal(page.headers.get("x-content-type-options"), "nosniff");
    assert.equal(page.headers.get("cache-control"), "no-store");
    assert.equal((await fetch(`${server.origin}/api/state`)).status, 401);
    assert.equal((await api("/api/state", { headers: { Origin: "http://evil.example" } })).status, 403);
    assert.equal((await api("/api/edit", { method: "POST", headers: { "Content-Type": "text/plain" }, body: {} })).status, 415);
    assert.equal((await api("/api/state")).status, 200);
    assert.equal((await api("/config.json")).status, 404);
    assert.equal((await api("/api/constructor/x", { method: "POST", body: {} })).status, 404);
    assert.equal((await api("/api/tenants/drop", { method: "POST", body: {} })).status, 404);
});

test("server save requires a fresh reviewed preview and validation", async (t) => {
    const { dir, file, api } = await withServer(t, { ...example, custom: "keep" });
    let state = await (await api("/api/state")).json();
    state = await (await api("/api/edit", { method: "POST", body: { version: state.version,
        edits: [{ op: "set", keys: ["timezone"], value: "UTC" }] } })).json();
    assert.equal(state.dirty, true);
    let response = await api("/api/save", { method: "POST", body: { version: state.version, reviewedHash: "0".repeat(64) } });
    assert.equal(response.status, 409);
    const preview = await (await api("/api/preview", { method: "POST", body: { version: state.version } })).json();
    assert.ok(preview.diff.some((l) => l.kind === "add" && l.text.includes("UTC")));
    response = await api("/api/save", { method: "POST", body: { version: preview.version, reviewedHash: preview.hash } });
    assert.equal(response.status, 200);
    const saved = JSON.parse(await fs.readFile(file, "utf8"));
    assert.equal(saved.timezone, "UTC");
    assert.equal(saved.custom, "keep");
    assert.ok((await fs.readdir(dir)).some((n) => n.startsWith("config.json.bak-")));

    const invalid = await (await api("/api/edit", { method: "POST", body: { version: (await response.json()).version,
        edits: [{ op: "unset", keys: ["mode"] }] } })).json();
    const invalidPreview = await (await api("/api/preview", { method: "POST", body: { version: invalid.version } })).json();
    response = await api("/api/save", { method: "POST", body: { version: invalidPreview.version, reviewedHash: invalidPreview.hash } });
    assert.equal(response.status, 422);
});

test("server refuses to save over an externally changed file", async (t) => {
    const { file, api } = await withServer(t, example);
    let state = await (await api("/api/state")).json();
    state = await (await api("/api/edit", { method: "POST", body: { version: state.version,
        edits: [{ op: "set", keys: ["timezone"], value: "UTC" }] } })).json();
    const preview = await (await api("/api/preview", { method: "POST", body: { version: state.version } })).json();
    await fs.writeFile(file, serialize({ ...example, timezone: "Europe/Berlin", external: true }));
    const response = await api("/api/save", { method: "POST", body: { version: preview.version, reviewedHash: preview.hash } });
    assert.equal(response.status, 409);
    assert.equal(JSON.parse(await fs.readFile(file, "utf8")).external, true);
});

async function httpUi(t, value = example, options) {
    const f = await withServer(t, value === null ? undefined : value);
    const requests = [];
    const get = await canvasUi(async (route, init) => {
        requests.push({ route, body: init.body && JSON.parse(init.body), method: init.method });
        return fetch(`${f.server.origin}${route}`, { ...init,
            headers: { ...init.headers, Authorization: `Bearer ${f.server.token}` } });
    }, options);
    return { ...f, get, requests };
}
const search = async (get, text) => { get("search").value = text; await get("search").events.input(); };
const previewDiff = get => toolbarAction(get, "preview");
const showPins = async get => {
    if (get("options").getAttribute("aria-expanded") !== "true") await get("options").click();
    const header = get("pin-settings").querySelector("button");
    if (header.getAttribute("aria-expanded") !== "true") await header.click();
};
const chooseView = async (get, name) => {
    await get("views").click();
    await get("view-actions").querySelectorAll('[role="menuitemradio"]').find(button => button.textContent === name).click();
};

// Only the separately loaded editor module is synthetic here. The production
// React bundle, DOM, draft API and save boundary remain real.
function editorBoundary(window) {
    const records = { models: [], editors: [], themes: [] };
    const createModel = value => {
        const listeners = new Set();
        const model = { disposed: false, getValue: () => value,
            setValue(next) { value = next; listeners.forEach(listener => listener()); },
            subscribe(listener) { listeners.add(listener); return { dispose: () => listeners.delete(listener) }; },
            dispose() { model.disposed = true; listeners.clear(); } };
        records.models.push(model); return model;
    };
    const createControl = (host, options, diff = false) => {
        const node = window.document.createElement("textarea");
        node.setAttribute("aria-label", options.ariaLabel);
        host.append(node);
        let model, render;
        const control = {
            disposed: false, options, node,
            focus: () => node.focus(), layout() {},
            updateOptions(next) { Object.assign(options, next); node.readOnly = options.readOnly; },
            getValue: () => model.getValue(),
            setModel(next) {
                model = diff ? next.modified : next;
                control.original = diff ? next.original : undefined;
                render = model.subscribe(() => { node.value = model.getValue(); });
                node.value = model.getValue();
            },
            onDidChangeModelContent: listener => model.subscribe(listener),
            onDidBlurEditorWidget(listener) {
                node.addEventListener("focusout", listener);
                return { dispose: () => node.removeEventListener("focusout", listener) };
            },
            dispose() { control.disposed = true; render?.dispose(); node.remove(); },
        };
        node.addEventListener("input", () => { if (!node.readOnly) model.setValue(node.value); });
        control.updateOptions(options);
        if (options.model) control.setModel(options.model);
        records.editors.push(control); return control;
    };
    window.BriefingMonaco = { editor: {
        createModel, create: (host, options) => createControl(host, options),
        createDiffEditor: (host, options) => createControl(host, options, true),
        defineTheme: (_name, theme) => records.themes.push(theme), setTheme() {},
    } };
    return records;
}
async function finishEditorLoad(get, type = "load") {
    get.document.querySelector('script[src="/monaco.js"]').dispatchEvent(new get.window.Event(type));
    await get.settle();
}

test("local Monaco assets and workers keep the same-origin security boundary", async t => {
    const { server } = await withServer(t, example);
    const routes = ["/monaco.js", "/monaco.css", "/codicon.ttf", "/monaco-editor-worker.js", "/monaco-json-worker.js"];
    const responses = await Promise.all(routes.map(route => fetch(`${server.origin}${route}`)));
    assert.deepEqual(responses.map(response => response.status), [200, 200, 200, 200, 200]);
    assert.deepEqual(responses.map(response => response.headers.get("content-type").split(";")[0]),
        ["text/javascript", "text/css", "font/ttf", "text/javascript", "text/javascript"]);
    assert.match(responses[0].headers.get("content-security-policy"), /worker-src 'self';/);
    assert.match(responses[0].headers.get("content-security-policy"), /font-src 'self';/);
    assert.match(responses[0].headers.get("content-security-policy"), /img-src 'self' data:;/);
    assert.match(responses[0].headers.get("content-security-policy"), /script-src 'self';/);
    assert.match(responses[0].headers.get("content-security-policy"), /connect-src 'self';/);
    assert.doesNotMatch(responses[0].headers.get("content-security-policy"), /unsafe-eval|https:|blob:/);
    assert.equal((await fetch(`${server.origin}/node_modules/monaco-editor/package.json`)).status, 401);
    const notices = await fs.readFile(path.join(extensionDir, "assets", "THIRD-PARTY-NOTICES.txt"), "utf8");
    assert.match(notices, /monaco-editor 0\.58\.0/);
    assert.match(notices, /ThirdPartyNotices/);
    const editor = await fs.readFile(path.join(extensionDir, "ui", "monaco.mjs"), "utf8");
    assert.match(editor, /enableSchemaRequest: false/);
    await Promise.all(responses.map(response => response.arrayBuffer()));
});

test("JSON and Monaco previews show the exact complete draft without changing approval", async t => {
    const custom = { preserved: "</pre><img src=x onerror=alert(1)>" };
    let records;
    const { get, file, requests } = await httpUi(t, { ...example, custom }, {
        setup: window => { records = editorBoundary(window); },
    });
    const original = await fs.readFile(file, "utf8");
    const timezone = fieldControl(get, "/timezone");
    timezone.value = "UTC"; await timezone.events.change();
    await chooseView(get, "JSON");
    await finishEditorLoad(get);
    const json = records.editors.at(-1);
    assert.equal(json.node.readOnly, true);
    assert.deepEqual(JSON.parse(json.node.value), { ...example, custom, timezone: "UTC" });
    assert.equal(get("json-view").querySelector("img"), null);
    assert.equal(requests.filter(request => request.route === "/api/save").length, 0);
    await previewDiff(get);
    assert.equal(json.disposed, true);
    const diff = records.editors.at(-1);
    assert.equal(diff.node.readOnly, true);
    assert.equal(diff.options.originalEditable, false);
    assert.equal(diff.original.getValue(), original);
    assert.equal(diff.node.value, serialize({ ...example, custom, timezone: "UTC" }));
    await get("save").click();
    assert.equal(get("confirm-save").disabled, true);
    assert.equal(records.editors.at(-1).original.getValue(), original);
    assert.equal(records.editors.at(-1).node.value, diff.node.value);
    assert.equal(await fs.readFile(file, "utf8"), original);
    await get("reviewed").click(); await get("confirm-save").click();
    assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), { ...example, custom, timezone: "UTC" });
});

test("Monaco JSON input retains invalid text, commits through leaf edits and follows host theme", async t => {
    let records;
    const { get, file, requests, server } = await httpUi(t, example, {
        setup: window => { records = editorBoundary(window); },
    });
    const original = await fs.readFile(file, "utf8");
    await search(get, "/todo/evidence_list_aliases"); await finishEditorLoad(get);
    const input = records.editors.at(-1).node;
    input.value = "{bad"; await input.events.input(); await input.events.blur();
    assert.equal(input.value, "{bad");
    assert.match(get("messages").textContent, /valid JSON object/);
    assert.equal(get("save").disabled, true);
    input.value = '{"List":["Alias"]}'; await input.events.input(); await input.events.blur();
    assert.deepEqual(server.binding.snapshot().fields.find(field => field.pointer === "/todo/evidence_list_aliases").value, { List: ["Alias"] });
    assert.equal(input.value, JSON.stringify({ List: ["Alias"] }, null, 2));
    assert.equal(get("save").disabled, false);
    assert.equal(await fs.readFile(file, "utf8"), original);
    assert.deepEqual(requests.filter(request => request.route === "/api/edit").at(-1).body.edits,
        [{ keys: ["todo", "evidence_list_aliases"], op: "set", value: { List: ["Alias"] } }]);
    get.document.body.setAttribute("data-color-mode", "dark");
    get.document.documentElement.style.setProperty("--background-color-default", "#202124");
    get.document.documentElement.style.setProperty("--text-color-default", "#eeeeee");
    await get.settle();
    assert.equal(records.themes.at(-1).base, "vs-dark");
    assert.equal(records.themes.at(-1).colors["editor.background"], "#202124");
    assert.equal(records.themes.at(-1).colors["editor.foreground"], "#eeeeee");
    await get("fields").querySelector("label").click();
    assert.equal(get.document.activeElement, input);
    await chooseView(get, "Changes");
    assert.equal(records.editors.at(-1).disposed, true);
    assert.equal(records.models.every(model => model.disposed), true);
});

test("late Monaco loading cannot mount an inactive view", async t => {
    let records;
    const { get } = await httpUi(t, example, { setup: window => { records = editorBoundary(window); } });
    await chooseView(get, "JSON");
    await chooseView(get, "Fields");
    await finishEditorLoad(get);
    assert.equal(records.models.length, 0);
    await chooseView(get, "JSON");
    assert.equal(get("json-body-editor").dataset.ready, "true");
    assert.equal(records.models.length, 1);
    await chooseView(get, "Fields");
    assert.equal(records.models[0].disposed, true);
});

test("Monaco loading errors preserve a usable plain-text JSON input", async t => {
    const { get, server, file } = await httpUi(t);
    const original = await fs.readFile(file, "utf8");
    await search(get, "/todo/evidence_list_aliases");
    const input = fieldControl(get, "/todo/evidence_list_aliases");
    input.value = "{unfinished"; await input.events.input();
    await finishEditorLoad(get, "error");
    assert.match(get("fields").querySelector('[role="alert"]').textContent, /Code editor unavailable/);
    assert.equal(input.value, "{unfinished");
    assert.equal(get.visible(input.id), true);
    assert.equal(get("save").disabled, true);
    input.value = '{"List":["Alias"]}'; await input.events.change();
    assert.deepEqual(server.binding.snapshot().fields.find(field => field.pointer === "/todo/evidence_list_aliases").value, { List: ["Alias"] });
    assert.equal(get("save").disabled, false);
    assert.equal(await fs.readFile(file, "utf8"), original);
});

const timezoneOptions = get => [...get.document.querySelectorAll('[role="option"]')];
test("timezone combobox filters IANA zones by city and applies a choice only to the draft until approved", async t => {
    const { get, file, requests } = await httpUi(t);
    const original = await fs.readFile(file, "utf8");
    const input = fieldControl(get, "/timezone");
    assert.equal(input.getAttribute("role"), "combobox");
    await input.events.keydown({ key: "n" }).completion;
    input.value = "new york";
    await input.events.input();
    assert.equal(input.getAttribute("aria-expanded"), "true");
    assert.equal(timezoneOptions(get).length, 1);
    assert.match(timezoneOptions(get)[0].textContent, /^America\/New_York \(UTC-0[45]:00\)$/);
    assert.deepEqual(requests.filter(request => request.route === "/api/edit"), []);
    await timezoneOptions(get)[0].click();
    assert.equal(fieldControl(get, "/timezone").value, "America/New_York");
    assert.deepEqual(requests.filter(request => request.route === "/api/edit").map(request => request.body.edits),
        [[{ keys: ["timezone"], op: "set", value: "America/New_York" }]]);
    assert.equal(await fs.readFile(file, "utf8"), original);
    await approveSave(get);
    assert.equal(JSON.parse(await fs.readFile(file, "utf8")).timezone, "America/New_York");
});

test("timezone combobox finds zones by UTC offset and stores only the IANA identifier", async t => {
    const { get, requests } = await httpUi(t);
    const input = fieldControl(get, "/timezone");
    await input.events.keydown({ key: "u" }).completion;
    input.value = "utc+5:30";
    await input.events.input();
    const colombo = timezoneOptions(get).find(option => option.textContent === "Asia/Colombo (UTC+05:30)");
    assert.ok(colombo);
    assert.equal(timezoneOptions(get).every(option => option.textContent.endsWith("(UTC+05:30)")), true);
    await colombo.click();
    assert.equal(fieldControl(get, "/timezone").value, "Asia/Colombo");
    assert.deepEqual(requests.filter(request => request.route === "/api/edit").map(request => request.body.edits),
        [[{ keys: ["timezone"], op: "set", value: "Asia/Colombo" }]]);
});
test("timezone combobox keeps a typed host-specific identifier and reports no matches", async t => {
    const { get, requests } = await httpUi(t);
    const input = fieldControl(get, "/timezone");
    await input.events.keydown({ key: "W" }).completion;
    input.value = "W. Europe Standard Time";
    await input.events.input();
    assert.match(timezoneOptions(get).map(option => option.textContent).join(), /No matching timezones/);
    assert.equal(timezoneOptions(get)[0].getAttribute("aria-disabled"), "true");
    await input.events.keydown({ key: "Escape" }).completion;
    await input.events.blur();
    assert.equal(fieldControl(get, "/timezone").value, "W. Europe Standard Time");
    assert.deepEqual(requests.filter(request => request.route === "/api/edit").map(request => request.body.edits),
        [[{ keys: ["timezone"], op: "set", value: "W. Europe Standard Time" }]]);
});

test("local output field validates, clears stale pairing and saves only config, not output directories", async t => {
    const { get, file, dir, server } = await httpUi(t);
    const original = await fs.readFile(file, "utf8");
    const output = path.join(os.tmpdir(), `${path.basename(dir)}-published`);
    let input = fieldControl(get, "/local_output_folder");
    input.value = "relative";
    await input.events.change();
    assert.equal(get("save").disabled, true);
    assert.ok(server.binding.snapshot().errors.some(error => error.startsWith("/local_output_folder:")));
    input = fieldControl(get, "/local_output_folder");
    input.value = ` "${output}" `;
    await input.events.change();
    assert.equal(fieldControl(get, "/local_output_folder").value, output);
    assert.equal(fieldControl(get, "/onedrive_web_folder").value, "");
    assert.equal(get("save").disabled, false);
    assert.equal(await fs.readFile(file, "utf8"), original);
    await approveSave(get);
    const saved = JSON.parse(await fs.readFile(file, "utf8"));
    assert.equal(saved.local_output_folder, output);
    assert.equal(Object.hasOwn(saved, "onedrive_folder"), false);
    assert.equal(Object.hasOwn(saved, "onedrive_web_folder"), false);
    await assert.rejects(fs.stat(output), { code: "ENOENT" });
});

test("Overview owns the OneDrive subsection and dialog opener while the header shows the DATA folder", async (t) => {
    const { get, server, requests } = await httpUi(t);
    const panel = get("folder-panel");
    const toolbar = get.document.body.querySelector(".toolbar-shell");
    assert.ok(toolbar.compareDocumentPosition(get("main")) & get.window.Node.DOCUMENT_POSITION_FOLLOWING);
    assert.equal(get("tab-panel").contains(panel), true);
    assert.equal(panel.className, "subsection");
    assert.equal(panel.hidden, false);
    assert.equal(get("folder-heading").tag, "h3");
    assert.equal(get.document.getElementById("tab-onedrive_folder"), null);
    assert.equal(get("tab-general").querySelector(".tab-count").textContent, "13");
    assert.equal(get.document.getElementById("data-panel"), null);
    assert.equal(get.document.body.querySelector("header").contains(get("data-location")), true);
    assert.equal(get("data-location").textContent, `Data folder: ${path.dirname(server.binding.file)}`);
    assert.equal(panel.contains(get("data-location")), false);
    assert.equal(panel.contains(get("choose-online-folder")), true);
    assert.equal(panel.contains(get("find-connections")), false);
    assert.equal(get("folder-dialog").contains(get("find-connections")), true);
    assert.equal(panel.contains(get("fields")), false);
    assert.equal(panel.contains(fieldControl(get, "/onedrive_web_folder")), true);
    assert.equal(panel.contains(fieldControl(get, "/local_output_folder")), true);
    assert.equal(get("local-links").textContent, "Remove OneDrive link");
    assert.equal(get("local-links").disabled, false);
    assert.match(panel.textContent, /Use local file links instead\. Teams delivery requires OneDrive web links\./);
    assert.equal(fieldControl(get, "/local_output_folder").readOnly, false);
    assert.equal(panel.contains(fieldControl(get, "/onedrive_folder/drive_id")), true);
    assert.equal(panel.contains(fieldControl(get, "/onedrive_folder/item_id")), true);
    assert.equal(fieldControl(get, "/onedrive_web_folder").readOnly, true);
    await search(get, "/mail/");
    assert.equal(get.visible("folder-panel"), false);
    await chooseView(get, "Changes");
    await get("commands").click();
    get("command-search").value = "OneDrive folder";
    await get("command-search").events.input();
    await get("command-results").children[0].click();
    assert.equal(get.visible("folder-panel"), true);
    assert.equal(get("form-view").hidden, false);
    assert.equal(get("tab-panel").contains(get("folder-panel")), true);
    assert.equal(get("tab-general").getAttribute("aria-selected"), "true");
    assert.equal(get("search").value, "");
    assert.equal(get.document.activeElement, get("choose-online-folder"));
    assert.deepEqual(requests.map(request => request.route), ["/api/state"]);
});

test("the DATA folder line stays after edits, with no DATA selection command", async (t) => {
    const { get, server } = await httpUi(t);
    const line = `Data folder: ${path.dirname(server.binding.file)}`;
    const timezone = fieldControl(get, "/timezone");
    timezone.value = "UTC";
    await timezone.events.change();
    assert.equal(server.binding.snapshot().dirty, true);
    assert.equal(get("data-location").textContent, line);
    await get("commands").click();
    assert.equal(get("command-results").children.some(button => /DATA/.test(button.textContent)), false);
});

test("opening the online picker loads connections asynchronously and Cancel only discards online selection", async (t) => {
    const { get, server, file, requests } = await httpUi(t);
    const original = await fs.readFile(file, "utf8");
    const opener = get("choose-online-folder");
    assert.equal(get("folder-dialog").open, false);
    await opener.click();
    assert.equal(get("folder-dialog").open, true);
    assert.equal(get.document.activeElement, get("find-connections"));
    assert.deepEqual(requests.map(request => request.route), ["/api/state", "/api/folders/connections", "/api/state"]);
    await get.keydown(get("find-connections"), "Escape").completion;
    assert.equal(get("folder-dialog").open, false);
    assert.equal(get.document.activeElement, opener);
    assert.equal(server.binding.snapshot().dirty, false);
    assert.deepEqual(requests.map(request => request.route), ["/api/state", "/api/folders/connections", "/api/state", "/api/folders/cancel-online"]);
    assert.equal(await fs.readFile(file, "utf8"), original);
});

test("folder search finds the General subsection and hides it for unrelated or unmatched fields", async (t) => {
    const { get, requests } = await httpUi(t);
    await search(get, "OneDrive folder");
    assert.equal(get("tab-general").getAttribute("aria-selected"), "true");
    assert.equal(get("folder-panel").hidden, false);
    assert.equal(get("tab-panel").contains(get("folder-panel")), true);
    await search(get, "/onedrive_folder/item_id");
    assert.equal(get("folder-panel").contains(fieldControl(get, "/onedrive_folder/item_id")), true);
    assert.equal(get("folder-fields").querySelectorAll(".field").length, 1);
    await search(get, "/timezone");
    assert.equal(get.visible("folder-panel"), false);
    assert.ok(fieldControl(get, "/timezone"));
    assert.equal(get.exists("folder-fields"), false);
    assert.equal(get.document.body.querySelectorAll('[id="field-timezone"]').length, 1);
    await search(get, "no such setting exists");
    assert.equal(get.visible("folder-panel"), false);
    assert.equal(get.document.getElementById("tab-panel"), null);
    assert.match(get("fields").textContent, /No matching fields/);
    await search(get, "");
    assert.equal(get("folder-panel").hidden, false);
    assert.equal(get("folder-fields").querySelectorAll(".field").length, 4);
    assert.deepEqual(requests.map(request => request.route), ["/api/state"]);
});

test("native search, sections, views, command filtering and panel pins never write or look up metadata", async (t) => {
    const { get, requests } = await httpUi(t);
    const initial = requests.length;
    await search(get, "/podcast/speech");
    assert.equal(get("tab-podcast").getAttribute("aria-selected"), "true");
    assert.ok(fieldControl(get, "/podcast/speech/region"));
    await chooseView(get, "Changes");
    assert.equal(get("changes-view").hidden, false);
    await chooseView(get, "Fields");
    assert.equal(get("form-view").hidden, false);
    await get("commands").click();
    get("command-search").value = "save configuration";
    await get("command-search").events.input();
    assert.equal(get("command-results").children.length, 1);
    assert.equal(get("command-results").children[0].disabled, true);
    get("command-search").value = "not a command";
    await get("command-search").events.input();
    assert.equal(get("command-empty").hidden, false);
    await get("close-commands").click();
    await showPins(get);
    const pin = get("pin-actions").children.find(row => row.children[0].textContent === "Changes").children[1];
    await pin.click();
    assert.equal(get("pinned").children[0].textContent, "Changes");
    await get("pinned").children[0].click();
    assert.equal(get("changes-view").hidden, false);
    await showPins(get);
    await get("pin-actions").children.find(row => row.children[0].textContent === "Changes").children[1].click();
    assert.equal(get("pinned").hidden, true);
    assert.equal(requests.length, initial);
});

test("command keyboard navigation stays within enabled results and skips Close", async (t) => {
    const { get, requests } = await httpUi(t);
    const initial = requests.length;
    await get("commands").click();
    const down = get.keydown(get("command-search"), "ArrowDown");
    await down.completion;
    assert.equal(down.defaultPrevented, true);
    assert.equal(get.document.activeElement.textContent, "Fields");
    await get.keydown(get.document.activeElement, "End").completion;
    assert.equal(get.document.activeElement.textContent, "Reload from disk");
    await get.keydown(get.document.activeElement, "ArrowDown").completion;
    assert.equal(get.document.activeElement.textContent, "Fields");
    await get.keydown(get.document.activeElement, "Home").completion;
    await get.keydown(get.document.activeElement, "ArrowUp").completion;
    assert.equal(get.document.activeElement.textContent, "Reload from disk");
    await get.keydown(get.document.activeElement, "ArrowUp").completion;
    assert.equal(get.document.activeElement.textContent, "OneDrive folder");
    await get.keydown(get.document.activeElement, "ArrowUp").completion;
    assert.equal(get.document.activeElement.textContent, "Preview diff");
    get("command-search").value = "save configuration";
    await get("command-search").events.input();
    get("command-search").focus();
    assert.equal(get("command-results").children[0].disabled, true);
    const disabled = get.keydown(get("command-search"), "ArrowDown");
    await disabled.completion;
    assert.equal(disabled.defaultPrevented, false);
    assert.equal(get.document.activeElement, get("command-search"));
    assert.equal(requests.length, initial);
});

test("command search preserves native Home and End text navigation", async (t) => {
    const { get, requests } = await httpUi(t);
    const initial = requests.length;
    await get("commands").click();
    get("command-search").value = "configuration";
    const home = get.keydown(get("command-search"), "Home");
    await home.completion;
    assert.equal(home.defaultPrevented, false);
    assert.equal(get.document.activeElement, get("command-search"));
    const end = get.keydown(get("command-search"), "End");
    await end.completion;
    assert.equal(end.defaultPrevented, false);
    assert.equal(get.document.activeElement, get("command-search"));
    assert.equal(requests.length, initial);
});

test("compact More options popover exposes actions and restores focus on Escape without a request", async (t) => {
    const { get, requests } = await httpUi(t);
    const options = get("options");
    assert.equal(get.exists("options-panel"), false);
    assert.equal(options.getAttribute("aria-label"), "More options");
    assert.equal(options.getAttribute("aria-expanded"), "false");
    await options.click();
    assert.equal(options.getAttribute("aria-expanded"), "true");
    assert.equal(get.visible("options-panel"), true);
    assert.equal(get("options-panel").getAttribute("role"), "group");
    assert.equal(options.closest(".toolbar").contains(get("options-panel")), false);
    assert.equal(get("reload").textContent, "Reload from disk");
    assert.equal(get("preview").textContent, "Preview diff");
    assert.equal(get("pin-settings").querySelector("button").getAttribute("aria-expanded"), "false");
    get("reload").focus();
    await get.keydown(get("reload"), "Escape").completion;
    assert.equal(options.getAttribute("aria-expanded"), "false");
    assert.equal(get.visible("options-panel"), false);
    assert.equal(get.document.activeElement, options);
    assert.deepEqual(requests.map(request => request.route), ["/api/state"]);
});

test("Fluent pin disclosure changes panel-only pins without changing configuration", async (t) => {
    const { get, requests } = await httpUi(t);
    const options = get("options");
    await options.click();
    const header = get("pin-settings").querySelector("button");
    await header.click();
    assert.equal(header.getAttribute("aria-expanded"), "true");
    const buttons = get("pin-actions").querySelectorAll("button");
    await buttons[0].click();
    assert.equal(get("pinned").hidden, false);
    assert.equal(get("pinned").querySelector("button").textContent, "Fields");
    await buttons[0].click();
    assert.equal(get("pinned").hidden, true);
    await header.click();
    assert.equal(header.getAttribute("aria-expanded"), "false");
    assert.equal(options.getAttribute("aria-expanded"), "true");
    assert.deepEqual(requests.map(request => request.route), ["/api/state"]);
});

test("profile-style toolbar keeps labelled icon actions compact and shows the active view", async (t) => {
    const { get, requests } = await httpUi(t);
    const toolbar = get.document.querySelector(".toolbar");
    assert.deepEqual([...toolbar.children].filter(node => node.tagName === "BUTTON").map(button => button.id),
        ["views", "commands", "options", "save"]);
    for (const [id, label] of [["views", "Views"], ["commands", "Commands"], ["options", "More options"]]) {
        assert.equal(get(id).getAttribute("aria-label"), label);
        assert.equal(get(id).textContent, "");
        assert.ok(get(id).querySelector('svg[aria-hidden="true"]'));
    }
    assert.ok(get("search").closest(".search").querySelector('svg[aria-hidden="true"]'));
    assert.equal(get("search").getAttribute("aria-controls"), "fields");
    await get("views").click();
    const items = get("view-actions").querySelectorAll('[role="menuitemradio"]');
    assert.deepEqual(items.map(item => [item.textContent, item.getAttribute("aria-checked")]), [["Fields", "true"], ["Changes", "false"], ["JSON", "false"]]);
    await items[1].click();
    assert.equal(get("changes-view").hidden, false);
    assert.equal(get.document.activeElement, get("view-title"));
    await get("views").click();
    assert.equal(get("view-actions").querySelectorAll('[role="menuitemradio"]')[1].getAttribute("aria-checked"), "true");
    await get("options").click();
    assert.notEqual(get("views").getAttribute("aria-expanded"), "true");
    assert.equal(get("options").getAttribute("aria-expanded"), "true");
    assert.deepEqual(requests.map(request => request.route), ["/api/state"]);
});

test("Remove OneDrive link is disabled when no OneDrive binding exists", async (t) => {
    const config = structuredClone(example);
    delete config.onedrive_web_folder;
    delete config.onedrive_folder;
    const { get } = await httpUi(t, config);
    assert.equal(get("local-links").disabled, true);
});

for (const [name, metadata] of [
    ["a legacy URL", { onedrive_web_folder: example.onedrive_web_folder }],
    ["an empty folder binding", { onedrive_folder: {} }],
]) {
    test(`Remove OneDrive link clears ${name} only in the draft and keeps the local folder`, async t => {
        const local = { ...example };
        delete local.onedrive_folder;
        delete local.onedrive_web_folder;
        const original = { ...local, ...metadata };
        const { get, file } = await httpUi(t, original);
        assert.equal(get("local-links").disabled, false);
        await get("local-links").click();
        assert.equal(fieldControl(get, "/onedrive_web_folder").value, "");
        assert.equal(fieldControl(get, "/local_output_folder").value, local.local_output_folder);
        assert.equal(get("local-links").disabled, true);
        assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), original);
        await approveSave(get);
        await t.waitFor(() => assert.match(get("messages").textContent, /^Saved\./));
        assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), local);
    });
}

test("all subsection headers separate the title band from the content, including OneDrive actions", async (t) => {
    const { get, requests } = await httpUi(t);
    const check = () => {
        for (const section of get("tab-panel").querySelectorAll(".subsection")) {
            assert.deepEqual([...section.children].map(node => node.className), ["subsection-heading", "subsection-body"]);
            assert.equal(section.getAttribute("aria-labelledby"), section.children[0].id);
            assert.ok(section.children[1].querySelector(".field"));
        }
    };
    check();
    assert.equal(get("choose-online-folder").closest(".subsection-body").parentElement, get("folder-panel"));
    for (const tab of ["sources", "podcast", "delivery"]) { await get(`tab-${tab}`).click(); check(); }
    assert.deepEqual(requests.map(request => request.route), ["/api/state"]);
});

test("wrapped sticky toolbars reserve their actual height for section focus and scrolling", async (t) => {
    const { get, requests } = await httpUi(t);
    const shell = get.document.querySelector(".toolbar-shell");
    const root = get.document.documentElement;
    assert.equal(root.style.scrollPaddingTop, "48px");
    Object.defineProperty(shell, "offsetHeight", { value: 128 });
    await get.resize();
    assert.equal(root.style.scrollPaddingTop, "144px");
    assert.deepEqual(requests.map(request => request.route), ["/api/state"]);
});

test("field header badges distinguish unset, pending and read-only values without modifying configuration", async (t) => {
    const { delivery, ...config } = example;
    const { get, requests, server } = await httpUi(t, config);
    const timezone = fieldControl(get, "/timezone");
    assert.equal(timezone.closest(".field").querySelector(".field-status").textContent, "Set");
    timezone.value = "Unsubmitted timezone";
    await timezone.events.input();
    assert.equal(timezone.closest(".field").querySelector(".field-status").textContent, "Unapplied");
    const readonly = fieldControl(get, "/onedrive_web_folder").closest(".field").querySelector(".field-status");
    assert.equal(readonly.textContent, "Read-only");
    assert.equal(readonly.tabIndex, 0);
    await search(get, "/delivery/teams/enabled");
    const enabled = fieldControl(get, "/delivery/teams/enabled");
    assert.equal(enabled.closest(".field").querySelector(".field-status").textContent, "Not set");
    assert.equal(enabled.disabled, false);
    assert.equal(server.binding.snapshot().dirty, false);
    assert.deepEqual(requests.map(request => request.route), ["/api/state"]);
});

test("field descriptions belong to named help icons and stay associated with inputs and list editors", async (t) => {
    const { get, server, requests } = await httpUi(t);
    const timezone = fieldControl(get, "/timezone");
    const hint = get(timezone.getAttribute("aria-describedby"));
    const help = timezone.closest(".field").querySelector(".help-button");
    assert.equal(help.getAttribute("aria-label"), "Help for timezone");
    await help.click();
    assert.equal(get.tooltips()[0]?.textContent, hint.textContent);
    assert.equal(hint.textContent, server.binding.snapshot().fields.find(field => field.pointer === "/timezone").description);
    assert.equal(get("fields").querySelectorAll(".help").length, 0);
    await search(get, "Folder paths read fully");
    const list = fieldControl(get, "/mail/priority_folders");
    const listHint = get(list.getAttribute("aria-describedby"));
    const listHelp = list.closest(".field").querySelector(".help-button");
    assert.equal(listHelp.getAttribute("aria-label"), "Help for mail.priority_folders");
    await listHelp.click();
    assert.equal(get.tooltips()[0]?.textContent, listHint.textContent);
    assert.equal(listHint.textContent, server.binding.snapshot().fields.find(field => field.pointer === "/mail/priority_folders").description);
    assert.deepEqual(requests.map(request => request.route), ["/api/state"]);
});

test("help icons remain usable for unset fields and toggle or dismiss without edits or losing focus", async (t) => {
    const { delivery, ...config } = example;
    const { get, server, requests } = await httpUi(t, config);
    await search(get, "/delivery/teams/enabled");
    const input = fieldControl(get, "/delivery/teams/enabled");
    assert.equal(input.disabled, false);
    const head = input.closest(".field").querySelector(".field-head");
    const help = head.querySelector(".help-button");
    assert.equal(help.disabled, false);
    await help.click();
    assert.equal(get.tooltips().length, 1);
    await help.click();
    assert.equal(get.tooltips().length, 0);
    await help.click();
    assert.equal(get.tooltips().length, 1);
    await get.keydown(help, "Escape").completion;
    assert.equal(get.tooltips().length, 0);
    assert.equal(get.document.activeElement, help);
    await help.events.blur();
    assert.equal(get.tooltips().length, 0);
    assert.equal(server.binding.snapshot().dirty, false);
    assert.deepEqual(requests.map(request => request.route), ["/api/state"]);
});

test("Escape dismisses hover-only field help without moving focus from the editor", async (t) => {
    const { get, requests } = await httpUi(t);
    const input = fieldControl(get, "/timezone");
    const help = input.closest(".field").querySelector(".help-button");
    input.focus();
    help.dispatchEvent(new get.window.MouseEvent("pointerover", { bubbles: true }));
    await get.settle();
    assert.equal(get.tooltips().length, 1);
    await get.keydown(input, "Escape").completion;
    assert.equal(get.tooltips().length, 0);
    assert.equal(get.document.activeElement, input);
    assert.deepEqual(requests.map(request => request.route), ["/api/state"]);
});

test("tab panels have a section heading and named subsection cards for their fields", async (t) => {
    const { get, requests } = await httpUi(t);
    const panel = get("tab-panel");
    assert.equal(panel.tag, "section");
    assert.equal(panel.getAttribute("role"), "tabpanel");
    assert.equal(panel.getAttribute("aria-labelledby"), "tab-general");
    assert.equal(panel.querySelector("h2").textContent, "Overview");
    const subsection = panel.querySelector(".subsection");
    const heading = subsection.querySelector("h3");
    assert.equal(heading.textContent, "General");
    assert.equal(subsection.getAttribute("aria-labelledby"), heading.id);
    assert.equal(subsection.querySelectorAll("label").length, 3);
    assert.equal(panel.querySelectorAll(".subsection").length, 3);
    assert.equal(panel.querySelectorAll(".subsection")[1], get("folder-panel"));
    await get("tab-sources").click();
    assert.equal(get("tab-panel").querySelector("h2").textContent, "Sources");
    assert.deepEqual(get("tab-panel").querySelectorAll(".subsection").map(section => section.querySelector("h3").textContent), ["To Do", "Mail", "Teams"]);
    assert.deepEqual(requests.map(request => request.route), ["/api/state"]);
});

test("nested tab fields use separate parent-path cards and search omits empty cards", async (t) => {
    const { get, requests } = await httpUi(t);
    await get("tab-podcast").click();
    const sections = get("tab-panel").querySelectorAll(".subsection");
    assert.deepEqual(sections.map(section => section.querySelector("h3").textContent), ["General", "Speech"]);
    assert.deepEqual(sections[0].querySelectorAll(".path").map(node => node.textContent), ["podcast.enabled", "podcast.speech_approved"]);
    assert.deepEqual(sections[1].querySelectorAll(".path").map(node => node.textContent),
        ["podcast.speech.tenant_id", "podcast.speech.resource_id", "podcast.speech.region"]);
    await search(get, "/podcast/speech/region");
    assert.deepEqual(get("tab-panel").querySelectorAll(".subsection").map(section => section.querySelector("h3").textContent), ["Speech"]);
    assert.ok(fieldControl(get, "/podcast/speech/region"));
    await search(get, "/delivery/");
    assert.equal(get("tab-panel").querySelector(".subsection").querySelector("h3").textContent, "Teams");
    assert.deepEqual(requests.map(request => request.route), ["/api/state"]);
});

test("General owns a searchable Scan subsection without changing scan setting keys", async (t) => {
    const { get, server } = await httpUi(t);
    assert.equal(get.document.getElementById("tab-scan"), null);
    const section = get("tab-panel").querySelectorAll(".subsection")
        .find(node => node.querySelector("h3").textContent === "Scan");
    assert.ok(section);
    const fields = server.binding.snapshot().fields.filter(field => field.keys[0] === "scan");
    assert.equal(fields.length, 6);
    assert.deepEqual(section.querySelectorAll(".path").map(node => node.textContent),
        fields.map(field => field.keys.join(".")));
    await search(get, "/scan/");
    assert.equal(get("tab-general").getAttribute("aria-selected"), "true");
    assert.deepEqual(get("tab-panel").querySelectorAll(".subsection").map(node => node.querySelector("h3").textContent), ["Scan"]);
    const days = fieldControl(get, "/scan/max_days");
    days.value = "31";
    await days.events.change();
    assert.equal(server.binding.snapshot().fields.find(field => field.pointer === "/scan/max_days").value, 31);
});

test("Sources groups To Do, Mail and Teams source subsections without changing field keys or pending edits", async (t) => {
    const { get, server, requests } = await httpUi(t);
    assert.equal(get.document.getElementById("tab-todo"), null);
    assert.equal(get.document.getElementById("tab-mail"), null);
    assert.equal(get.document.getElementById("tab-teams"), null);
    assert.equal(get("tab-sources").getAttribute("aria-label"), "Sources, 11 fields");
    assert.equal(get("tab-sources").querySelector(".tab-count").textContent, "11");
    await get("tab-sources").click();
    const sections = get("tab-panel").querySelectorAll("section");
    assert.deepEqual(sections.map(section => section.querySelector("h3").textContent), ["To Do", "Mail", "Teams"]);
    assert.deepEqual(sections[0].querySelectorAll(".path").map(node => node.textContent),
        ["todo.target_list", "todo.evidence_lists", "todo.evidence_list_aliases"]);
    assert.deepEqual(sections[1].querySelectorAll(".path").map(node => node.textContent),
        ["mail.excluded_folders", "mail.notification_folders", "mail.priority_folders", "mail.priority_rule_names", "mail.deadline_keywords"]);
    assert.deepEqual(sections[2].querySelectorAll(".path").map(node => node.textContent),
        ["teams.channel_scan_teams", "teams.engagement_team_pattern", "teams.mention_sweep"]);
    const target = fieldControl(get, "/todo/target_list");
    target.value = "Unapplied list name";
    await target.events.input();
    await get("tab-general").click();
    await get("tab-sources").click();
    assert.equal(fieldControl(get, "/todo/target_list").value, "Unapplied list name");
    await fieldControl(get, "/mail/priority_folders").click();
    assert.equal(get("items-path").textContent, "/mail/priority_folders");
    await get("cancel-items").click();
    assert.equal(fieldControl(get, "/todo/target_list").value, "Unapplied list name");
    assert.equal(get("save").disabled, true);
    assert.equal(server.binding.snapshot().dirty, false);
    assert.deepEqual(requests.map(request => request.route), ["/api/state"]);
});

test("Sources search shows only matching To Do, Mail or Teams subsections with the correct count", async (t) => {
    const { get, requests } = await httpUi(t);
    await search(get, "/mail/");
    assert.equal(get("tab-sources").getAttribute("aria-label"), "Sources, 5 fields");
    assert.equal(get("tab-sources").querySelector(".tab-count").textContent, "5");
    assert.deepEqual(get("tab-panel").querySelectorAll("h3").map(heading => heading.textContent), ["Mail"]);
    assert.ok(fieldControl(get, "/mail/priority_rule_names"));
    await search(get, "/todo/target_list");
    assert.equal(get("tab-sources").getAttribute("aria-label"), "Sources, 1 field");
    assert.equal(get("tab-sources").querySelector(".tab-count").textContent, "1");
    assert.deepEqual(get("tab-panel").querySelectorAll("h3").map(heading => heading.textContent), ["To Do"]);
    assert.ok(fieldControl(get, "/todo/target_list"));
    assert.deepEqual(requests.map(request => request.route), ["/api/state"]);
});

test("section keyboard and overflow keep the active section reachable without a backend action", async (t) => {
    const { get, requests } = await httpUi(t);
    const initial = requests.length;
    const tabs = get("fields").querySelector(".tabs");
    get("tab-general").focus();
    await get("tab-general").events.keydown({ key: "End" }).completion;
    const active = get("fields").querySelectorAll("[role=tab]").find(tab => tab.getAttribute("aria-selected") === "true");
    assert.equal(get.document.activeElement, active);
    // Explicit fake measurements exercise the algorithm only, not browser layout.
    await get.resize(320);
    assert.equal(tabs.querySelector('[role="tab"]').id, "tab-general");
    assert.equal(active.hasAttribute("data-overflowing"), false);
    assert.ok(tabs.querySelectorAll('[data-overflowing]').length);
    const more = tabs.querySelector(".tab-more");
    assert.notEqual(more.style.display, "none");
    await more.click();
    await get.document.querySelectorAll('[role="menuitem"]').find(button =>
        button.getAttribute("aria-label") === "Overview, 13 fields").click();
    assert.equal(get("tab-general").getAttribute("aria-selected"), "true");
    assert.equal(get("tab-general").hasAttribute("data-overflowing"), false);
    assert.equal(fieldControl(get, "/timezone").value, example.timezone);
    assert.equal(get.document.activeElement, get("tab-general"));
    assert.equal(requests.length, initial);
});

test("section tabs separate labels, counts and validation badges like the profile canvas", async (t) => {
    const { get, requests } = await httpUi(t, { ...example, timezone: 17 });
    const tab = get("tab-general");
    assert.match(tab.children[0].textContent, /^Overview/);
    assert.equal(tab.querySelector(".tab-count").textContent, "13");
    assert.equal(tab.querySelector(".tab-error").textContent, "!");
    assert.equal(tab.getAttribute("aria-label"), "Overview, 13 fields, 1 with errors");
    assert.equal(get("tab-sources").querySelector(".tab-error"), null);
    assert.ok(get("fields").querySelector(".fui-TabList"));
    assert.deepEqual(requests.map(request => request.route), ["/api/state"]);
});

test("field headings use readable labels and separate technical paths without changing label associations", async (t) => {
    const { get, requests } = await httpUi(t);
    const timezone = fieldControl(get, "/timezone");
    const field = timezone.closest(".field");
    const label = field.querySelector("label");
    assert.equal(label.textContent, "timezone *");
    assert.equal(label.htmlFor, timezone.id);
    assert.equal(label.querySelector("code"), null);
    assert.equal(field.querySelector(".path").textContent, "timezone");
    await search(get, "/todo/evidence_list_aliases");
    const aliases = fieldControl(get, "/todo/evidence_list_aliases");
    assert.equal(aliases.closest(".field").querySelector("label").textContent, "evidence list aliases");
    assert.equal(aliases.closest(".field").querySelector("label").htmlFor, aliases.id);
    assert.equal(aliases.closest(".field").querySelector(".path").textContent, "todo.evidence_list_aliases");
    assert.deepEqual(requests.map(request => request.route), ["/api/state"]);
});

test("More sections mirrors badges, announces hidden errors and supports profile-style menu keys", async (t) => {
    const { get, requests } = await httpUi(t, { ...example, timezone: 17,
        mail: { ...example.mail, deadline_keywords: 17 } });
    await get("tab-delivery").click();
    const tabs = get("fields").querySelector(".tabs");
    await get.resize(320);
    const more = get("fields").querySelector(".tab-more");
    const summary = more;
    const hidden = tabs.querySelectorAll('[role="tab"][data-overflowing]');
    assert.match(summary.textContent, /^More /);
    assert.equal(summary.querySelector(".tab-count").textContent, String(hidden.length));
    assert.equal(summary.querySelector(".tab-error").textContent, "!");
    assert.equal(summary.getAttribute("aria-label"), `More sections, ${hidden.length} hidden, 2 fields with errors`);
    await summary.click();
    const items = get.document.querySelectorAll('[role="menuitem"]');
    const general = items.find(item => item.getAttribute("aria-label") === get("tab-general").getAttribute("aria-label"));
    assert.ok(general.classList.contains("fui-MenuItem"));
    assert.equal(general.querySelector(".tab-count").textContent, "13");
    assert.equal(general.querySelector(".tab-error").textContent, "!");
    items[0].focus();
    await get.keydown(get.document.activeElement, "Home").completion;
    assert.equal(get.document.activeElement, items[0]);
    await get.keydown(get.document.activeElement, "ArrowUp").completion;
    assert.equal(get.document.activeElement, items.at(-1));
    await get.keydown(get.document.activeElement, "Escape").completion;
    assert.notEqual(summary.getAttribute("aria-expanded"), "true");
    assert.equal(get.document.activeElement, summary);
    await summary.click();
    await get.document.querySelectorAll('[role="menuitem"]').find(item =>
        item.getAttribute("aria-label") === get("tab-general").getAttribute("aria-label")).click();
    assert.equal(get("tab-general").getAttribute("aria-selected"), "true");
    assert.equal(get.document.activeElement, get("tab-general"));
    assert.deepEqual(requests.map(request => request.route), ["/api/state"]);
});

test("a wider tab bar clears overflow and returns menu focus to the selected tab", async (t) => {
    const { get, requests } = await httpUi(t);
    const tabs = get("fields").querySelector(".tabs");
    await get.resize(320);
    const more = get("fields").querySelector(".tab-more");
    await more.click();
    get.document.querySelector('[role="menuitem"]').focus();
    await get.resize(10000);
    assert.equal(more.style.display, "none");
    assert.notEqual(more.getAttribute("aria-expanded"), "true");
    assert.equal(get.document.activeElement, get("tab-general"));
    assert.equal(tabs.querySelectorAll('[role="tab"][data-overflowing]').length, 0);
    assert.deepEqual(requests.map(request => request.route), ["/api/state"]);
});

test("Fluent dialogs work without the native dialog API and keep configuration unchanged", async (t) => {
    const { get, requests } = await httpUi(t, example, { resizeObserver: false });
    await get("commands").click();
    assert.equal(get("command-dialog").getAttribute("role"), "dialog");
    assert.equal(get("command-dialog").open, true);
    await get("close-commands").click();
    assert.equal(get("command-dialog").open, false);
    assert.equal(requests.length, 1);
});

for (const name of ["excluded_folders", "notification_folders", "priority_folders", "priority_rule_names", "deadline_keywords"]) {
    test(`mail.${name} displays exact tags with an inline accessible list editor button`, async (t) => {
        const values = [" Inbox / 客戶 ", "Repeated", "Repeated", "<b>literal</b>"];
        const { get, file, server, requests } = await httpUi(t, { ...example, mail: { ...example.mail, [name]: values } });
        const original = await fs.readFile(file, "utf8");
        await search(get, `/mail/${name}`);
        const add = fieldControl(get, `/mail/${name}`);
        const tags = add.closest(".fui-TagGroup");
        assert.ok(tags);
        assert.deepEqual(tags.querySelectorAll(".tag").map(tag => tag.textContent), values);
        assert.equal(tags.querySelector("b"), null);
        assert.equal(add.textContent, "+");
        assert.equal(add.getAttribute("aria-label"), `Edit mail.${name}`);
        assert.equal(add.getAttribute("aria-haspopup"), "dialog");
        assert.equal(add.getAttribute("aria-controls"), "items-dialog");
        await add.click();
        assert.equal(get("items-dialog").open, true);
        assert.equal(get("mailbox-picker").hidden, name === "deadline_keywords");
        assert.equal(get("items-list").querySelectorAll(".fui-InteractionTag").length, values.length);
        await get("cancel-items").click();
        assert.equal(get("items-dialog").open, false);
        assert.equal(get.document.activeElement, add);
        assert.deepEqual(server.binding.snapshot().fields.find(field => field.pointer === `/mail/${name}`).value, values);
        assert.equal(await fs.readFile(file, "utf8"), original);
        assert.deepEqual(requests.map(request => request.route), ["/api/state"]);
    });
}

test("empty mailbox tags retain a plus button that edits the list only in the draft", async (t) => {
    const { get, file, server } = await httpUi(t, { ...example, mail: { ...example.mail, priority_rule_names: [] } });
    const original = await fs.readFile(file, "utf8");
    await search(get, "/mail/priority_rule_names");
    const add = fieldControl(get, "/mail/priority_rule_names");
    assert.equal(add.parentElement.parentElement.querySelectorAll(".tag").length, 0);
    assert.equal(add.textContent, "+");
    await add.click();
    get("item-input").value = "New priority rule";
    await get("item-input").events.input();
    await get("add-item").click();
    await get("items-form").events.submit();
    assert.equal(get("items-dialog").open, false);
    const updated = fieldControl(get, "/mail/priority_rule_names");
    assert.deepEqual(updated.parentElement.parentElement.querySelectorAll(".tag").map(tag => tag.textContent), ["New priority rule"]);
    assert.deepEqual(server.binding.snapshot().fields.find(field => field.pointer === "/mail/priority_rule_names").value, ["New priority rule"]);
    assert.equal(await fs.readFile(file, "utf8"), original);
});

test("empty deadline keywords use the manual tag editor and Apply changes only the draft", async (t) => {
    const { get, file, server, requests } = await httpUi(t, { ...example, mail: { ...example.mail, deadline_keywords: [] } });
    const original = await fs.readFile(file, "utf8");
    await search(get, "/mail/deadline_keywords");
    const add = fieldControl(get, "/mail/deadline_keywords");
    assert.equal(add.textContent, "+");
    assert.equal(add.parentElement.parentElement.querySelectorAll(".tag").length, 0);
    await add.click();
    assert.equal(get("mailbox-picker").hidden, true);
    get("item-input").value = "due tomorrow";
    await get("item-input").events.input();
    await get("add-item").click();
    await get("items-form").events.submit();
    assert.equal(get("items-dialog").open, false);
    const updated = fieldControl(get, "/mail/deadline_keywords");
    assert.deepEqual(updated.parentElement.parentElement.querySelectorAll(".tag").map(tag => tag.textContent), ["due tomorrow"]);
    assert.equal(get.document.activeElement, updated);
    assert.deepEqual(server.binding.snapshot().fields.find(field => field.pointer === "/mail/deadline_keywords").value, ["due tomorrow"]);
    assert.deepEqual(requests.filter(request => request.route.startsWith("/api/mailbox/")), []);
    assert.equal(await fs.readFile(file, "utf8"), original);
});

test("profile-style list keyboard input adds with Enter and item activation removes without applying", async (t) => {
    const { get, file, server, requests } = await httpUi(t, { ...example, mail: { ...example.mail, deadline_keywords: [] } });
    const original = await fs.readFile(file, "utf8");
    await search(get, "/mail/deadline_keywords");
    await fieldControl(get, "/mail/deadline_keywords").click();
    get("item-input").value = "due tomorrow";
    await get("item-input").events.input();
    const enter = get.keydown(get("item-input"), "Enter");
    await enter.completion;
    assert.equal(enter.defaultPrevented, true);
    assert.equal(get("item-input").value, "");
    assert.equal(get("items-list").querySelectorAll(".fui-InteractionTag").length, 1);
    assert.equal(get("items-dialog").open, true);
    const item = get("items-list").querySelector('button[aria-label="Remove item 1: due tomorrow"]');
    assert.equal(item.textContent, "due tomorrow");
    await item.click();
    assert.equal(get("items-list").querySelectorAll(".fui-InteractionTag").length, 0);
    assert.equal(server.binding.snapshot().dirty, false);
    assert.equal(await fs.readFile(file, "utf8"), original);
    assert.deepEqual(requests.map(request => request.route), ["/api/state"]);
});

test("an unset required mailbox list is editable and Apply keeps an explicit empty list", async (t) => {
    const { priority_folders, ...mail } = example.mail;
    const { get, requests, server, file } = await httpUi(t, { ...example, mail });
    const original = await fs.readFile(file, "utf8");
    await search(get, "/mail/priority_folders");
    const add = fieldControl(get, "/mail/priority_folders");
    assert.equal(add.textContent, "+");
    assert.equal(add.disabled, false);
    await add.click();
    assert.equal(get("items-dialog").open, true);
    assert.equal(get("items-repair").hidden, true);
    assert.deepEqual(requests.map(request => request.route), ["/api/state"]);
    await get("items-form").events.submit();
    const field = server.binding.snapshot().fields.find(field => field.pointer === "/mail/priority_folders");
    assert.equal(field.set, true);
    assert.deepEqual(field.value, []);
    assert.deepEqual(server.binding.snapshot().errors, []);
    assert.equal(await fs.readFile(file, "utf8"), original);
});

test("list Apply preserves duplicate values and unknown properties while Cancel discards list intent only", async (t) => {
    const { get, file, server } = await httpUi(t, { ...example, future: { keep: true } });
    await search(get, "/scope/blocked_domains");
    await fieldControl(get, "/scope/blocked_domains").click();
    get("item-input").value = "duplicate.example.invalid";
    await get("item-input").events.input();
    await get("add-item").click();
    get("item-input").value = "duplicate.example.invalid";
    await get("item-input").events.input();
    await get("add-item").click();
    await get("items-form").events.submit();
    const values = server.binding.snapshot().fields.find(field => field.pointer === "/scope/blocked_domains").value;
    assert.deepEqual(values, ["customer.example.invalid", "duplicate.example.invalid", "duplicate.example.invalid"]);
    assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")).scope, example.scope);
    await fieldControl(get, "/scope/blocked_domains").click();
    await get("items-list").querySelector('button[aria-label^="Remove item"]').click();
    await get("cancel-items").click();
    assert.deepEqual(server.binding.snapshot().fields.find(field => field.pointer === "/scope/blocked_domains").value, values);
    await approveSave(get);
    assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")).future, { keep: true });
    assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")).scope.blocked_domains, values);
});

for (const [kind, invalid] of [["null", null], ["object", { keepUntilApply: true }]]) {
    test(`stored ${kind} list values require explicit replacement and survive Cancel unchanged`, async (t) => {
        const config = { ...example, todo: { ...example.todo, evidence_lists: invalid }, future: { keep: true } };
        const { get, file, server, requests } = await httpUi(t, config);
        const original = await fs.readFile(file, "utf8");
        await search(get, "/todo/evidence_lists");
        await fieldControl(get, "/todo/evidence_lists").click();
        assert.equal(get("items-dialog").open, true);
        assert.equal(get("items-repair").hidden, false);
        assert.match(get("items-repair").textContent, /not a list.*replacement.*Save.*Cancel/);
        assert.match(get("apply-items").textContent, /Replace/);
        assert.equal(get("items-list").querySelectorAll(".fui-InteractionTag").length, 0);
        get("item-input").value = "Discard this replacement";
        await get("item-input").events.input();
        await get("add-item").click();
        assert.deepEqual(server.binding.snapshot().fields.find(field => field.pointer === "/todo/evidence_lists").value, invalid);
        assert.equal(server.binding.snapshot().dirty, false);
        await get("cancel-items").click();
        assert.equal(get("items-dialog").open, false);
        assert.deepEqual(server.binding.snapshot().fields.find(field => field.pointer === "/todo/evidence_lists").value, invalid);
        assert.equal(await fs.readFile(file, "utf8"), original);
        assert.deepEqual(requests.map(request => request.route), ["/api/state"]);
        await fieldControl(get, "/todo/evidence_lists").click();
        assert.equal(get("items-list").querySelectorAll(".fui-InteractionTag").length, 0);
        get("item-input").value = example.todo.evidence_lists[0];
        await get("item-input").events.input();
        await get("add-item").click();
        get("item-input").value = example.todo.evidence_lists[0];
        await get("item-input").events.input();
        await get("add-item").click();
        await get("items-form").events.submit();
        const replacement = [example.todo.evidence_lists[0], example.todo.evidence_lists[0]];
        assert.equal(get("items-dialog").open, false);
        assert.deepEqual(server.binding.snapshot().fields.find(field => field.pointer === "/todo/evidence_lists").value, replacement);
        assert.equal(await fs.readFile(file, "utf8"), original);
        await approveSave(get);
        assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), {
            ...config, todo: { ...config.todo, evidence_lists: replacement },
        });
    });
}

test("unadded list text survives navigation and preview and blocks Apply and Save", async (t) => {
    const { get, server, requests } = await httpUi(t);
    const timezone = fieldControl(get, "/timezone");
    timezone.value = "UTC";
    await timezone.events.change();
    assert.equal(get("save").disabled, false);
    await search(get, "/todo/evidence_lists");
    await fieldControl(get, "/todo/evidence_lists").click();
    get("item-input").value = "Unadded list";
    get("item-input").events.input();
    await search(get, "timezone");
    await chooseView(get, "Changes");
    await previewDiff(get);
    await get("items-form").events.submit();
    assert.equal(get("item-input").value, "Unadded list");
    assert.match(get("items-error").textContent, /Add the new item/);
    assert.equal(get("save").disabled, true);
    assert.equal(server.binding.snapshot().dirty, true);
    assert.equal(requests.filter(request => request.route === "/api/edit").length, 1);
    await get("cancel-items").click();
    assert.equal(get("item-input").value, "");
});

test("stale list dialogs retain intent but cannot edit a newer shared draft", async (t) => {
    const { get, server, requests } = await httpUi(t);
    await search(get, "/todo/evidence_lists");
    await fieldControl(get, "/todo/evidence_lists").click();
    get("item-input").value = "Retain me";
    await get("item-input").events.input();
    await get("add-item").click();
    const state = server.binding.snapshot();
    await server.binding.mutate("edit", { ...state, edits: [{ keys: ["timezone"], op: "set", value: "UTC" }] });
    await get("items-form").events.submit();
    assert.match(get("items-error").textContent, /shared draft or DATA binding changed/);
    assert.match(get("items-list").textContent, /Retain me/);
    assert.equal(get("items-dialog").open, true);
    assert.equal(requests.filter(request => request.route === "/api/edit").length, 0);
    assert.deepEqual(server.binding.snapshot().fields.find(field => field.pointer === "/todo/evidence_lists").value, example.todo.evidence_lists);
});

test("unsubmitted malformed object input survives search, tabs, views and failure without enabling Save", async (t) => {
    const { get, server } = await httpUi(t);
    await search(get, "/todo/evidence_list_aliases");
    const area = fieldControl(get, "/todo/evidence_list_aliases");
    area.value = "{ invalid";
    area.events.input();
    await search(get, "");
    await get("tab-general").click();
    await chooseView(get, "Changes");
    await previewDiff(get);
    await search(get, "/todo/evidence_list_aliases");
    assert.equal(fieldControl(get, "/todo/evidence_list_aliases").value, "{ invalid");
    await fieldControl(get, "/todo/evidence_list_aliases").events.change();
    assert.match(get("messages").textContent, /valid JSON object/);
    assert.equal(get("save").disabled, true);
    assert.equal(server.binding.snapshot().dirty, false);
});

test("schema-invalid object input remains visible until an explicit correction succeeds", async (t) => {
    const { get, server } = await httpUi(t);
    await search(get, "/todo/evidence_list_aliases");
    const area = fieldControl(get, "/todo/evidence_list_aliases");
    area.value = '{"Flagged email":"not an array"}';
    await area.events.change();
    assert.ok(server.binding.snapshot().errors.some(error => error.startsWith("/todo/evidence_list_aliases")));
    assert.equal(get("save").disabled, true);
    assert.deepEqual(JSON.parse(fieldControl(get, "/todo/evidence_list_aliases").value), { "Flagged email": "not an array" });
    await search(get, "");
    await get("tab-general").click();
    await chooseView(get, "Changes");
    await search(get, "/todo/evidence_list_aliases");
    assert.deepEqual(JSON.parse(fieldControl(get, "/todo/evidence_list_aliases").value), { "Flagged email": "not an array" });
    const correction = fieldControl(get, "/todo/evidence_list_aliases");
    correction.value = '{"Flagged email":["Flagged Emails","Flagged Emails"]}';
    await correction.events.change();
    assert.deepEqual(server.binding.snapshot().errors, []);
    assert.deepEqual(JSON.parse(fieldControl(get, "/todo/evidence_list_aliases").value), { "Flagged email": ["Flagged Emails", "Flagged Emails"] });
    assert.deepEqual(server.binding.snapshot().fields.find(field => field.pointer === "/todo/evidence_list_aliases").value,
        { "Flagged email": ["Flagged Emails", "Flagged Emails"] });
    assert.equal(get("save").disabled, false);
});

test("closed enums and optional unset stay distinct from explicit defaults", async (t) => {
    const { get, server } = await httpUi(t);
    const mode = fieldControl(get, "/mode");
    assert.equal(mode.tag, "select");
    assert.deepEqual(mode.children.map(option => option.value), ["dry_run", "persist"]);
    mode.value = "persist";
    await mode.events.change();
    await search(get, "/delivery/teams/enabled");
    const enabled = fieldControl(get, "/delivery/teams/enabled");
    assert.equal(enabled.tag, "select");
    assert.equal(enabled.value, "false");
    assert.deepEqual(enabled.children.map(option => option.value), ["", "true", "false"]);
    assert.equal(enabled.parentElement.querySelector('[aria-label="Set /delivery/teams/enabled"]'), null);
    enabled.value = "";
    await enabled.events.change();
    assert.equal(server.binding.snapshot().fields.find(field => field.pointer === "/delivery/teams/enabled").set, false);
    const unset = fieldControl(get, "/delivery/teams/enabled");
    assert.equal(unset.disabled, false);
    assert.equal(unset.value, "");
    assert.match(get("tab-panel").textContent, /not set \(default false\)/);
    unset.value = "false";
    await unset.events.change();
    const field = server.binding.snapshot().fields.find(field => field.pointer === "/delivery/teams/enabled");
    assert.equal(field.set, true);
    assert.equal(field.value, false);
});

test("missing required fields are editable without Set checkboxes and blank required values stay invalid", async (t) => {
    const { timezone, ...config } = example;
    const { get, server, file } = await httpUi(t, config);
    const original = await fs.readFile(file, "utf8");
    assert.equal(get("fields").querySelectorAll('.field [type="checkbox"]').length, 0);
    await search(get, "/podcast/enabled");
    assert.equal(get("fields").querySelectorAll('[type="checkbox"]').length, 0);
    await search(get, "/timezone");
    const input = fieldControl(get, "/timezone");
    assert.equal(input.disabled, false);
    assert.equal(input.value, "");
    input.value = "UTC";
    await input.events.change();
    assert.deepEqual(server.binding.snapshot().errors, []);
    const updated = fieldControl(get, "/timezone");
    updated.value = "";
    await updated.events.change();
    const field = server.binding.snapshot().fields.find(field => field.pointer === "/timezone");
    assert.equal(field.set, true);
    assert.equal(field.value, "");
    assert.ok(server.binding.snapshot().errors.some(error => error.startsWith("/timezone")));
    assert.equal(get("save").disabled, true);
    assert.equal(await fs.readFile(file, "utf8"), original);
});

test("missing required boolean and enum fields can be set directly, including false", async (t) => {
    const { mode, teams: { mention_sweep, ...teams }, ...config } = example;
    const { get, server } = await httpUi(t, { ...config, teams });
    const modeSelect = fieldControl(get, "/mode");
    assert.equal(modeSelect.disabled, false);
    assert.equal(modeSelect.value, "");
    assert.equal(modeSelect.children[0].disabled, true);
    modeSelect.value = "dry_run";
    await modeSelect.events.change();
    await search(get, "/teams/mention_sweep");
    const boolean = fieldControl(get, "/teams/mention_sweep");
    assert.equal(boolean.disabled, false);
    assert.equal(boolean.value, "");
    assert.equal(boolean.children[0].disabled, true);
    boolean.value = "false";
    await boolean.events.change();
    assert.equal(get("fields").querySelectorAll('[type="checkbox"]').length, 0);
    const fields = server.binding.snapshot().fields;
    assert.equal(fields.find(field => field.pointer === "/teams/mention_sweep").value, false);
    assert.deepEqual(server.binding.snapshot().errors, []);
});

test("clearing an optional string unsets it while preserving siblings and allowing direct entry", async (t) => {
    const config = structuredClone(example);
    config.podcast.speech = { ...config.podcast.speech, region: "westeurope", future: "keep" };
    const { get, server, file } = await httpUi(t, config);
    const original = await fs.readFile(file, "utf8");
    await search(get, "/podcast/speech/region");
    const input = fieldControl(get, "/podcast/speech/region");
    input.value = "  ";
    await input.events.change();
    assert.equal(server.binding.snapshot().fields.find(field => field.pointer === "/podcast/speech/region").set, false);
    const unset = fieldControl(get, "/podcast/speech/region");
    assert.equal(unset.value, "");
    assert.equal(unset.disabled, false);
    assert.equal(await fs.readFile(file, "utf8"), original);
    await approveSave(get);
    const saved = JSON.parse(await fs.readFile(file, "utf8"));
    assert.equal(Object.hasOwn(saved.podcast.speech, "region"), false);
    assert.equal(saved.podcast.speech.future, "keep");
    const next = fieldControl(get, "/podcast/speech/region");
    next.value = "northeurope";
    await next.events.change();
    assert.equal(server.binding.snapshot().fields.find(field => field.pointer === "/podcast/speech/region").value, "northeurope");
    assert.equal(Object.hasOwn(JSON.parse(await fs.readFile(file, "utf8")).podcast.speech, "region"), false);
});

test("optional object input can be cleared or emptied without losing nonempty maps", async (t) => {
    const { evidence_list_aliases, ...todo } = example.todo;
    const { get, server, file } = await httpUi(t, { ...example, todo });
    const original = await fs.readFile(file, "utf8");
    await search(get, "/todo/evidence_list_aliases");
    assert.equal(fieldControl(get, "/todo/evidence_list_aliases").value, "");
    const area = fieldControl(get, "/todo/evidence_list_aliases");
    area.value = '{"List":[]}';
    await area.events.change();
    assert.deepEqual(server.binding.snapshot().fields.find(field => field.pointer === "/todo/evidence_list_aliases").value, { List: [] });
    const updated = fieldControl(get, "/todo/evidence_list_aliases");
    updated.value = " \n";
    await updated.events.change();
    assert.equal(server.binding.snapshot().fields.find(field => field.pointer === "/todo/evidence_list_aliases").set, false);
    assert.equal(fieldControl(get, "/todo/evidence_list_aliases").disabled, false);
    assert.equal(get("save").disabled, true);
    const replacement = fieldControl(get, "/todo/evidence_list_aliases");
    replacement.value = '{"List":["Alias"]}';
    await replacement.events.change();
    const emptied = fieldControl(get, "/todo/evidence_list_aliases");
    emptied.value = "{}";
    await emptied.events.change();
    assert.equal(server.binding.snapshot().fields.find(field => field.pointer === "/todo/evidence_list_aliases").set, false);
    assert.equal(get("save").disabled, true);
    assert.equal(await fs.readFile(file, "utf8"), original);
});

test("empty optional list Apply unsets it, Cancel keeps it and a missing list stays editable", async (t) => {
    const config = structuredClone(example);
    config.scope.blocked_domains = ["example.invalid"];
    const { get, server, file } = await httpUi(t, config);
    const original = await fs.readFile(file, "utf8");
    await search(get, "/scope/blocked_domains");
    await fieldControl(get, "/scope/blocked_domains").click();
    await get("items-list").querySelector('button[aria-label^="Remove item"]').click();
    await get("cancel-items").click();
    assert.deepEqual(server.binding.snapshot().fields.find(field => field.pointer === "/scope/blocked_domains").value, ["example.invalid"]);
    await fieldControl(get, "/scope/blocked_domains").click();
    await get("items-list").querySelector('button[aria-label^="Remove item"]').click();
    await get("items-form").events.submit();
    assert.equal(server.binding.snapshot().fields.find(field => field.pointer === "/scope/blocked_domains").set, false);
    assert.equal(await fs.readFile(file, "utf8"), original);
    await approveSave(get);
    assert.equal(Object.hasOwn(JSON.parse(await fs.readFile(file, "utf8")).scope, "blocked_domains"), false);
    const button = fieldControl(get, "/scope/blocked_domains");
    assert.equal(button.disabled, false);
    await button.click();
    get("item-input").value = "new.example.invalid";
    await get("item-input").events.input();
    await get("add-item").click();
    await get("items-form").events.submit();
    assert.deepEqual(server.binding.snapshot().fields.find(field => field.pointer === "/scope/blocked_domains").value, ["new.example.invalid"]);
});

test("optional false and zero remain explicit and blank optional numbers are unset", async () => {
    const fields = describeFields(example, schema).filter(field =>
        ["/podcast/enabled", "/scan/overlap_hours"].includes(field.pointer))
        .map(field => ({ ...field, required: false, set: false, value: undefined }));
    let state = { fields, errors: [], warnings: [], unknown: [], exists: true, dirty: false, hash: "synthetic", version: 0 };
    const edits = [];
    const get = await canvasUi(async (route, options) => {
        if (route === "/api/edit") {
            const [edit] = JSON.parse(options.body).edits;
            edits.push(edit);
            state = { ...state, version: state.version + 1,
                fields: state.fields.map(field => field.keys.join(".") === edit.keys.join(".")
                    ? { ...field, set: edit.op === "set", value: edit.value } : field) };
        }
        return { ok: true, json: async () => state };
    });
    await search(get, "/podcast/enabled");
    const boolean = fieldControl(get, "/podcast/enabled");
    assert.equal(boolean.value, "");
    boolean.value = "false";
    await boolean.events.change();
    await search(get, "/scan/overlap_hours");
    const zero = fieldControl(get, "/scan/overlap_hours");
    assert.equal(zero.value, "");
    zero.value = "0";
    await zero.events.change();
    assert.deepEqual(edits.map(edit => [edit.op, edit.value]), [["set", false], ["set", 0]]);
    const number = fieldControl(get, "/scan/overlap_hours");
    number.value = "";
    Object.defineProperty(number, "validity", { configurable: true, value: { badInput: true } });
    await number.events.change();
    assert.equal(edits.length, 2);
    assert.match(get("messages").textContent, /enter a whole number/);
    assert.equal(get("save").disabled, true);
    Object.defineProperty(number, "validity", { configurable: true, value: { badInput: false } });
    await number.events.change();
    assert.deepEqual(edits.at(-1), { keys: ["scan", "overlap_hours"], op: "unset" });
});

test("Create with defaults starts a dry-run draft, requires a tenant and warns on a second use", async (t) => {
    const { get, requests, server, file, dir } = await httpUi(t, null);
    await toolbarAction(get, "defaults");
    assert.equal(get.visible("defaults-dialog"), false);
    const state = server.binding.snapshot();
    assert.deepEqual(requests.map(r => r.route), ["/api/state", "/api/edit"]);
    assert.deepEqual(state.errors, ["/microsoft_tenant_id: required"]);
    assert.equal(get("save").disabled, true);
    assert.match(get("messages").textContent, /tenant/i);
    const draft = JSON.parse(state.text);
    assert.deepEqual(draft, {
        mode: "dry_run", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        scan: example.scan, decisions: example.decisions, retention: example.retention,
        todo: { target_list: "Daily Briefing", evidence_lists: [] },
        scope: { excluded_senders: [] },
        mail: { excluded_folders: [], notification_folders: [], priority_folders: [], priority_rule_names: [], deadline_keywords: [] },
        teams: { channel_scan_teams: [], engagement_team_pattern: "(?!)", mention_sweep: false },
        podcast: { enabled: false, speech_approved: false }, delivery: { teams: { enabled: false } },
    });
    assert.equal(state.hasOneDriveMetadata, false);
    assert.equal(draft.local_output_folder, undefined);
    await toolbarAction(get, "defaults");
    assert.equal(get("defaults-dialog").open, true);
    assert.match(get("defaults-dialog").textContent, /unsaved/i);
    await get("defaults-dialog").events.cancel();
    assert.equal(get("defaults-dialog").open, false);
    assert.equal(server.binding.snapshot().version, state.version);

    const tenant = fieldControl(get, "/microsoft_tenant_id");
    tenant.value = "synthetic-tenant";
    await tenant.events.change();
    assert.deepEqual(await fs.readdir(dir), []);
    await get("save").click();
    assert.equal(get.visible("overwrite-warning"), false);
    await get("reviewed").click();
    await get("confirm-save").click();
    assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), { ...draft, microsoft_tenant_id: tenant.value });
});

test("Create with defaults warns before resetting operational settings and preserves personal settings through Save", async (t) => {
    const original = {
        ...example, mode: "persist", timezone: "Asia/Tokyo", microsoft_tenant_id: "synthetic-tenant",
        todo: { ...example.todo, target_list: "My tasks" }, custom: { keep: true },
        scan: { ...example.scan, overlap_hours: 1, custom: 42 },
        decisions: { ...example.decisions, max_new_per_run: 1 }, retention: { ...example.retention, runs_days: 60 },
        podcast: { ...example.podcast, speech_approved: true }, delivery: { teams: { enabled: true, include_podcast_link: false } },
    };
    const { get, requests, server, file, dir } = await httpUi(t, original);
    await get("commands").click();
    await get("command-results").children.find(button => button.textContent === "Create with defaults").click();
    assert.equal(get("defaults-dialog").open, true);
    assert.match(get("defaults-dialog").textContent, /config\.json already exists/i);
    assert.match(get("defaults-dialog").textContent, /replaces scan, decision and retention settings/i);
    assert.match(get("defaults-dialog").textContent, /dry run.*turns off.*Teams delivery/is);
    await get("cancel-defaults").click();
    assert.equal(get("defaults-dialog").open, false);
    assert.deepEqual(requests.map(r => r.route), ["/api/state"]);
    assert.deepEqual(JSON.parse(server.binding.snapshot().text), original);

    const timezone = fieldControl(get, "/timezone");
    timezone.value = "UTC";
    await timezone.events.change();
    await previewDiff(get);
    const prior = server.binding.snapshot();
    await toolbarAction(get, "reload");
    await toolbarAction(get, "defaults");
    assert.equal(get("defaults-dialog").open, true);
    assert.equal(server.binding.snapshot().version, prior.version);
    await get("confirm-defaults").click();
    assert.equal(get("defaults-dialog").open, false);
    const next = server.binding.snapshot();
    assert.equal(next.file, file);
    assert.equal(next.version, prior.version + 1);
    assert.equal(get.visible("diff"), false);
    assert.deepEqual(JSON.parse(next.text), {
        ...original, mode: "dry_run", timezone: "UTC",
        scan: { ...example.scan, custom: 42 }, decisions: example.decisions, retention: example.retention,
        teams: { ...original.teams, mention_sweep: false }, podcast: { ...original.podcast, enabled: false, speech_approved: false },
        delivery: { teams: { enabled: false, include_podcast_link: false } },
    });
    await toolbarAction(get, "reload");
    assert.equal(server.binding.snapshot().version, next.version);
    await get("save").click();
    assert.match(get("overwrite-warning").textContent, /replace.*config\.json.*backup/i);
    assert.equal(get("confirm-save").disabled, true);
    assert.deepEqual(await fs.readdir(dir), ["config.json"]);
    assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), original);
    await get("reviewed").click();
    await get("confirm-save").click();
    assert.equal(await fs.readFile(file, "utf8"), next.text);
    assert.equal(await fs.readFile(path.join(dir, server.binding.snapshot().backup), "utf8"), serialize(original));
});

test("Create with defaults warns even for an existing empty object and rejects stale confirmation", async (t) => {
    const { get, server, file, requests } = await httpUi(t, {});
    await toolbarAction(get, "defaults");
    assert.equal(get("defaults-dialog").open, true);
    await get("close-defaults").click();
    assert.equal(get("defaults-dialog").open, false);
    assert.deepEqual(requests.map(r => r.route), ["/api/state"]);
    await toolbarAction(get, "defaults");
    assert.equal(get("defaults-dialog").open, true);
    const current = server.binding.snapshot();
    await server.binding.mutate("edit", { ...current, edits: [{ keys: ["mode"], op: "set", value: "persist" }] });
    await get("confirm-defaults").click();
    assert.equal(get("defaults-dialog").open, false);
    assert.match(get("messages").textContent, /changed|Start again/);
    assert.deepEqual(JSON.parse(server.binding.snapshot().text), { mode: "persist" });
    assert.equal(requests.filter(r => r.route === "/api/edit").length, 1);
    assert.equal(await fs.readFile(file, "utf8"), serialize({}));
});

test("Create with defaults cannot replace malformed JSON or unapplied input", async (t) => {
    const { get, file, requests } = await httpUi(t, "{");
    await get("options").click();
    assert.equal(get("defaults").disabled, true);
    assert.equal(await fs.readFile(file, "utf8"), "{");
    await fs.writeFile(file, serialize(example));
    await toolbarAction(get, "reload");
    const number = fieldControl(get, "/scan/overlap_hours");
    number.value = "";
    await number.events.change();
    await get("options").click();
    assert.equal(get("defaults").disabled, true);
    assert.equal(number.value, "");
    assert.deepEqual(requests.map(r => r.route), ["/api/state", "/api/discard"]);
});

test("Save opens a fresh preview, needs exact approval, and Cancel or Escape keeps the draft", async (t) => {
    const { get, requests, file, server } = await httpUi(t);
    const timezone = fieldControl(get, "/timezone");
    timezone.value = "UTC";
    await timezone.events.change();
    await previewDiff(get);
    get("save").focus();
    await get("save").click();
    assert.equal(requests.filter(request => request.route === "/api/preview").length, 2);
    assert.equal(get("confirm-save").disabled, true);
    assert.match(get("save-diff").textContent, /UTC/);
    assert.match(get("issues").textContent, /No issues found/);
    await get("save-form").events.submit();
    assert.equal(requests.filter(request => request.route === "/api/save").length, 0);
    get("reviewed").checked = true;
    await get("reviewed").events.change();
    assert.equal(get("confirm-save").disabled, false);
    await get("save-dialog").events.cancel();
    assert.equal(get("save-dialog").open, false);
    assert.equal(get.document.activeElement, get("save"));
    assert.equal(get("reviewed").checked, false);
    assert.equal(server.binding.snapshot().dirty, true);
    assert.equal(JSON.parse(await fs.readFile(file, "utf8")).timezone, example.timezone);
    await get("save").click();
    assert.equal(requests.filter(request => request.route === "/api/preview").length, 3);
    assert.equal(get("confirm-save").disabled, true);
    await get("cancel-save").click();
    await approveSave(get);
    assert.equal(JSON.parse(await fs.readFile(file, "utf8")).timezone, "UTC");
    const save = requests.find(request => request.route === "/api/save").body;
    assert.equal(typeof save.version, "number");
    assert.equal(typeof save.bindingRevision, "string");
    assert.equal(typeof save.selectionRevision, "number");
    assert.equal(typeof save.reviewedHash, "string");
});

test("pending input immediately revokes approval and failed shared edits preserve typed intent", async (t) => {
    const { get, server, requests } = await httpUi(t);
    const timezone = fieldControl(get, "/timezone");
    timezone.value = "UTC";
    await timezone.events.change();
    await get("save").click();
    get("reviewed").checked = true;
    get("reviewed").events.change();
    const next = fieldControl(get, "/timezone");
    next.value = "Europe/London";
    next.events.input();
    assert.equal(get("reviewed").checked, false);
    assert.equal(get("confirm-save").disabled, true);
    const before = server.binding.snapshot();
    await server.binding.mutate("edit", { ...before, edits: [{ keys: ["mode"], op: "set", value: "persist" }] });
    await next.events.change();
    assert.equal(fieldControl(get, "/timezone").value, "Europe/London");
    assert.match(get("messages").textContent, /changed|Start again/);
    assert.equal(get("confirm-save").disabled, true);
    const attempts = requests.filter(request => request.route === "/api/edit").length;
    await fieldControl(get, "/timezone").events.change();
    assert.equal(requests.filter(request => request.route === "/api/edit").length, attempts);
    assert.match(get("messages").textContent, /Unapplied input is retained/);
});

test("stale Save approval cannot overwrite a shared edit and is cleared on recovery", async (t) => {
    const { get, server, file } = await httpUi(t);
    const timezone = fieldControl(get, "/timezone");
    timezone.value = "UTC";
    await timezone.events.change();
    await get("save").click();
    get("reviewed").checked = true;
    get("reviewed").events.change();
    const state = server.binding.snapshot();
    await server.binding.mutate("edit", { ...state, edits: [{ keys: ["mode"], op: "set", value: "persist" }] });
    await get("save-form").events.submit();
    assert.equal(get("reviewed").checked, false);
    assert.equal(get("confirm-save").disabled, true);
    assert.match(get("confirm-hint").textContent, /changed|Start again/);
    assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), example);
    assert.equal(server.binding.snapshot().fields.find(field => field.pointer === "/mode").value, "persist");
});

test("Fluent layout ships local assets, scoped portal styling and host themes without browser storage", async () => {
    const html = await fs.readFile(path.join(extensionDir, "index.html"), "utf8");
    const css = await fs.readFile(path.join(extensionDir, "style.css"), "utf8");
    const app = await fs.readFile(path.join(extensionDir, "ui", "app.jsx"), "utf8");
    const pickers = await fs.readFile(path.join(extensionDir, "ui", "picker-controls.jsx"), "utf8");
    const theme = await fs.readFile(path.join(extensionDir, "ui", "theme.mjs"), "utf8");
    const bundle = await fs.readFile(path.join(extensionDir, "assets", "app.js"), "utf8");
    assert.match(html, /id="root"/);
    assert.match(html, /src="\/app.js"/);
    assert.ok(bundle.length > 0);
    assert.match(app, /<FluentProvider/);
    assert.match(pickers, /<DialogSurface/);
    assert.match(theme, /--background-color-default/);
    assert.match(app, /prefers-color-scheme: dark/);
    assert.match(css, /#root > \.canvas \{ min-height: 100vh/);
    assert.doesNotMatch(css, /^\.canvas \{ min-height/m);
    assert.match(css, /max-width: 640px/);
    assert.match(css, /position: sticky/);
    assert.doesNotMatch(app, /localStorage|sessionStorage|\/api\/preferences|innerHTML/);
    assert.doesNotMatch(pickers, /localStorage|sessionStorage|\/api\/preferences|innerHTML/);
    assert.match(html, /href="\/monaco.css"/);
    assert.doesNotMatch(html, /https?:|yaml-view/);
});

test("host theme resources override Fluent defaults without copying raw palette or internal variables", () => {
    const root = new Map([
        ["--background-color-default", "#202124"], ["--text-color-default", "#efefef"],
        ["--text-color-muted", "#ababab"], ["--border-color-default", "#555555"],
        ["--color-focus-outline", "#ffff00"], ["--true-color-blue", "#77aaff"],
        ["--true-color-blue-muted", "#123456"], ["--true-color-red", "#ff7777"],
        ["--font-sans", "Host Sans"], ["--font-mono", "Host Mono"],
        ["--font-weight-semibold", "650"], ["--text-body-medium", "15px"], ["--leading-body-medium", "23px"],
        ["--n-0", "not a semantic override"], ["--private-app-token", "not a canvas resource"],
    ]);
    const body = new Map([["--text-color-default", "#f0f0f0"]]);
    const doc = {
        documentElement: { getAttribute: name => name === "data-color-mode" ? "dark" : null },
        body: { getAttribute: () => null },
        defaultView: { getComputedStyle: element => ({ getPropertyValue: name => (element === doc.body ? body : root).get(name) ?? "" }) },
    };
    const light = { baseline: "light", fallback: "retained" }, dark = { baseline: "dark", fallback: "retained" };
    const theme = readHostTheme(doc, { matches: false }, light, dark);
    assert.equal(theme.baseline, "dark");
    assert.equal(theme.colorNeutralBackground2, "#202124");
    assert.equal(theme.colorNeutralForeground1, "#f0f0f0");
    assert.equal(theme.colorNeutralForeground2, "#ababab");
    assert.equal(theme.colorNeutralStroke1, "#555555");
    assert.equal(theme.colorStrokeFocus2, "#ffff00");
    assert.equal(theme.colorBrandBackground, "#77aaff");
    assert.equal(theme.colorNeutralBackground1Selected, "#123456");
    assert.equal(theme.colorPaletteRedForeground1, "#ff7777");
    assert.equal(theme.fontFamilyBase, "Host Sans");
    assert.equal(theme.fontFamilyMonospace, "Host Mono");
    assert.equal(theme.fontWeightSemibold, "650");
    assert.equal(theme.fontSizeBase300, "15px");
    assert.equal(theme.lineHeightBase300, "23px");
    assert.equal(theme.fallback, "retained");
    assert.equal(theme["--n-0"], undefined);
    assert.deepEqual(dark, { baseline: "dark", fallback: "retained" });
    root.clear(); body.clear();
    doc.documentElement.getAttribute = () => "light";
    assert.deepEqual(readHostTheme(doc, { matches: true }, light, dark), light);
    doc.documentElement.getAttribute = () => null;
    assert.deepEqual(readHostTheme(doc, { matches: true }, light, dark), dark);
});

test("late host theme changes update Fluent controls without editing or reloading the configuration", async t => {
    const { get, server, requests } = await httpUi(t);
    const before = server.binding.snapshot();
    get.document.documentElement.setAttribute("data-color-mode", "dark");
    get.document.documentElement.style.setProperty("--background-color-default", "#112233");
    get.document.documentElement.style.setProperty("--true-color-blue", "#88aaff");
    get.document.body.style.setProperty("--font-sans", "Host Theme Sans");
    await get.settle();
    const theme = get.window.getComputedStyle(get.document.querySelector("#root > .canvas"));
    assert.equal(theme.getPropertyValue("--colorNeutralBackground1"), "#112233");
    assert.equal(theme.getPropertyValue("--colorBrandBackground"), "#88aaff");
    assert.equal(theme.getPropertyValue("--fontFamilyBase"), "Host Theme Sans");
    assert.deepEqual(server.binding.snapshot(), before);
    assert.deepEqual(requests.map(request => request.route), ["/api/state"]);
});

test("panel pins reset in a fresh panel without a preferences request", async (t) => {
    const { get, server, requests } = await httpUi(t);
    await showPins(get);
    await get("pin-actions").children[0].children[1].click();
    assert.equal(get("pinned").hidden, false);
    const freshRequests = [];
    const fresh = await canvasUi((route, init) => {
        freshRequests.push({ route, method: init.method });
        return fetch(`${server.origin}${route}`, { ...init,
            headers: { ...init.headers, Authorization: `Bearer ${server.token}` } });
    });
    assert.equal(fresh("pinned").hidden, true);
    assert.equal(fresh("pinned").children.length, 0);
    assert.equal(requests.length, 1);
    assert.deepEqual(freshRequests, [{ route: "/api/state", method: "GET" }]);
});

test("integer controls retain incomplete input and require a whole number before updating the draft", async (t) => {
    const { get, server } = await httpUi(t);
    await search(get, "/scan/max_days");
    const number = fieldControl(get, "/scan/max_days");
    assert.equal(number.type, "number");
    number.value = "";
    await number.events.change();
    assert.match(get("messages").textContent, /whole number/);
    await search(get, "timezone");
    await search(get, "/scan/max_days");
    assert.equal(fieldControl(get, "/scan/max_days").value, "");
    assert.equal(server.binding.snapshot().dirty, false);
    const valid = fieldControl(get, "/scan/max_days");
    valid.value = "31";
    await valid.events.change();
    assert.equal(server.binding.snapshot().fields.find(field => field.pointer === "/scan/max_days").value, 31);
});
