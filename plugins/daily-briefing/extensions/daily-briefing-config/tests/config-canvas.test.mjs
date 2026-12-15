import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { canvasUi, fieldControl, approveSave } from "./ui-harness.mjs";
import {
    applyEdits, describeFields, diffLines, readConfig, resolveConfigPath, resolveOpenConfigPath,
    saveConfig, serialize, unknownPointers, validateConfig,
} from "../config-io.mjs";
import { createStore, loadSchema, startServer } from "../server.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const extensionDir = path.resolve(here, "..");
const pluginRoot = path.resolve(extensionDir, "../..");
const example = JSON.parse(await fs.readFile(path.join(pluginRoot, "configuration", "config.example.json"), "utf8"));
const schema = await loadSchema();

async function tempData(t, content) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "db-config-"));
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
    assert.ok(!(canvas.inputSchema.required ?? []).includes("configPath"));
    assert.equal(canvas.inputSchema.properties.configPath.minLength, 1);
    const entry = await fs.readFile(path.join(extensionDir, "extension.mjs"), "utf8");
    assert.match(entry, /\.\.\.declaration/);
    assert.match(entry, /canvases:\s*\{\s*definitions:/);
    for (const name of await fs.readdir(extensionDir)) {
        if (!/\.(mjs|js)$/.test(name)) continue;
        assert.doesNotMatch(await fs.readFile(path.join(extensionDir, name), "utf8"), /console\.(log|info|debug)/, name);
    }
});

test("example config validates and field model covers every supported setting", () => {
    assert.deepEqual(validateConfig(example, schema), { errors: [], warnings: [] });
    const fields = describeFields({}, schema);
    assert.equal(fields.length, 38);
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
    await get("preview").events.click();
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
    assert.match(get("messages").children[0].children.join(""), /valid JSON object/);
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

test("opening without input asks for an explicit config path without writing it", async (t) => {
    const { dir, file } = await tempData(t);
    let prompts = 0;
    const session = {
        capabilities: { ui: { elicitation: true } },
        ui: { input: async () => { prompts++; return file; } },
    };
    assert.equal(await resolveOpenConfigPath({ session }, pluginRoot), file);
    assert.equal(prompts, 1);
    assert.deepEqual(await fs.readdir(dir), []);
});

test("explicit paths and the same panel's bound file need no input dialog", async (t) => {
    const { file } = await tempData(t, example);
    assert.equal(await resolveOpenConfigPath({ input: { configPath: file } }, pluginRoot), await fs.realpath(file));
    assert.equal(await resolveOpenConfigPath({ input: {} }, pluginRoot, file), await fs.realpath(file));
    await assert.rejects(resolveOpenConfigPath({ input: { configPath: "" } }, pluginRoot, file), /absolute path/);
    await assert.rejects(resolveOpenConfigPath({ input: { configPath: null } }, pluginRoot, file), /absolute path/);
});

test("cancelled or unsupported path prompts do not guess a configuration file", async () => {
    const cancelled = {
        capabilities: { ui: { elicitation: true } },
        ui: { input: async () => null },
    };
    await assert.rejects(resolveOpenConfigPath({ session: cancelled }, pluginRoot), { code: "open_cancelled" });
    await assert.rejects(resolveOpenConfigPath({}, pluginRoot), { code: "path_required" });
});

test("prompted paths keep the existing file safety boundaries", async () => {
    for (const input of ["config.json", "\\\\server\\share\\config.json", path.join(pluginRoot, "configuration", "config.json")]) {
        const session = {
            capabilities: { ui: { elicitation: true } },
            ui: { input: async () => input },
        };
        await assert.rejects(resolveOpenConfigPath({ session }, pluginRoot), { code: "path_invalid" });
    }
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
    const f = await withServer(t, value);
    const requests = [];
    const get = await canvasUi(async (route, init) => {
        requests.push({ route, body: init.body && JSON.parse(init.body), method: init.method });
        return fetch(`${f.server.origin}${route}`, { ...init,
            headers: { ...init.headers, Authorization: `Bearer ${f.server.token}` } });
    }, options);
    return { ...f, get, requests };
}
const search = (get, text) => { get("search").value = text; get("search").events.input(); };
const chooseView = (get, name) => get("view-actions").children.find(button => button.textContent === name).click();

test("native search, sections, views, command filtering and panel pins never write or look up metadata", async (t) => {
    const { get, requests } = await httpUi(t);
    const initial = requests.length;
    search(get, "/podcast/speech");
    assert.equal(get("tab-podcast").getAttribute("aria-selected"), "true");
    assert.ok(fieldControl(get, "/podcast/speech/region"));
    await chooseView(get, "Changes");
    assert.equal(get("changes-view").hidden, false);
    await chooseView(get, "Fields");
    assert.equal(get("form-view").hidden, false);
    await get("commands").click();
    get("command-search").value = "save configuration";
    get("command-search").events.input();
    assert.equal(get("command-results").children.length, 1);
    assert.equal(get("command-results").children[0].disabled, true);
    get("command-search").value = "not a command";
    get("command-search").events.input();
    assert.equal(get("command-empty").hidden, false);
    await get("close-commands").click();
    const pin = get("pin-actions").children.find(row => row.children[0].textContent === "Changes").children[1];
    await pin.click();
    assert.equal(get("pinned").children[0].textContent, "Changes");
    await get("pinned").children[0].click();
    assert.equal(get("changes-view").hidden, false);
    await get("pin-actions").children.find(row => row.children[0].textContent === "Changes").children[1].click();
    assert.equal(get("pinned").hidden, true);
    assert.equal(requests.length, initial);
});

test("command keyboard navigation stays within enabled results and skips Close", async (t) => {
    const { get, requests } = await httpUi(t);
    const initial = requests.length;
    await get("commands").click();
    assert.equal(get.keydown(get("command-search"), "ArrowDown").defaultPrevented, true);
    assert.equal(get.document.activeElement.textContent, "Fields");
    get.keydown(get.document.activeElement, "End");
    assert.equal(get.document.activeElement.textContent, "Reload from disk");
    get.keydown(get.document.activeElement, "ArrowDown");
    assert.equal(get.document.activeElement.textContent, "Fields");
    get.keydown(get.document.activeElement, "Home");
    get.keydown(get.document.activeElement, "ArrowUp");
    assert.equal(get.document.activeElement.textContent, "Reload from disk");
    get.keydown(get.document.activeElement, "ArrowUp");
    assert.equal(get.document.activeElement.textContent, "DATA and online folder");
    get.keydown(get.document.activeElement, "ArrowUp");
    assert.equal(get.document.activeElement.textContent, "Preview diff");
    get("command-search").value = "save configuration";
    get("command-search").events.input();
    get("command-search").focus();
    assert.equal(get("command-results").children[0].disabled, true);
    assert.equal(get.keydown(get("command-search"), "ArrowDown").defaultPrevented, false);
    assert.equal(get.document.activeElement, get("command-search"));
    assert.equal(requests.length, initial);
});

test("command search preserves native Home and End text navigation", async (t) => {
    const { get, requests } = await httpUi(t);
    const initial = requests.length;
    await get("commands").click();
    get("command-search").value = "configuration";
    assert.equal(get.keydown(get("command-search"), "Home").defaultPrevented, false);
    assert.equal(get.document.activeElement, get("command-search"));
    assert.equal(get.keydown(get("command-search"), "End").defaultPrevented, false);
    assert.equal(get.document.activeElement, get("command-search"));
    assert.equal(requests.length, initial);
});

test("More options arrows reach the pin disclosure, not its invisible buttons", async (t) => {
    const { get, requests } = await httpUi(t);
    const options = get("options");
    const pinSettings = get("pin-actions").parentElement;
    const summary = pinSettings.querySelector("summary");
    const firstPin = get("pin-actions").querySelector("button");
    options.querySelector("summary").focus();
    get.keydown(get.document.activeElement, "ArrowDown");
    assert.equal(options.open, true);
    assert.equal(get.document.activeElement, get("reload"));
    get.keydown(get.document.activeElement, "ArrowDown");
    assert.equal(get.document.activeElement, get("preview"));
    assert.equal(pinSettings.open, false);
    assert.equal(firstPin.hidden, false);
    firstPin.focus();
    assert.equal(get.document.activeElement, get("preview"), "closed disclosure descendants cannot receive focus");
    assert.equal(get.keydown(get.document.activeElement, "ArrowDown").defaultPrevented, true);
    assert.equal(get.document.activeElement, summary);
    get.keydown(get.document.activeElement, "Home");
    assert.equal(get.document.activeElement, get("reload"));
    get.keydown(get.document.activeElement, "End");
    assert.equal(get.document.activeElement, summary);
    get.keydown(get.document.activeElement, "ArrowUp");
    assert.equal(get.document.activeElement, get("preview"));
    assert.deepEqual(requests.map(request => request.route), ["/api/state"]);
});

test("pin disclosure handles its own keyboard navigation and Escape before More options", async (t) => {
    const { get, requests } = await httpUi(t);
    const options = get("options");
    const pinSettings = get("pin-actions").parentElement;
    const summary = pinSettings.querySelector("summary");
    options.open = true;
    summary.focus();
    get.keydown(summary, "ArrowDown");
    assert.equal(pinSettings.open, true);
    const buttons = get("pin-actions").querySelectorAll("button");
    assert.equal(get.document.activeElement, buttons[0]);
    get.keydown(get.document.activeElement, "End");
    assert.equal(get.document.activeElement, buttons.at(-1));
    get.keydown(get.document.activeElement, "ArrowDown");
    assert.equal(get.document.activeElement, buttons[0]);
    get.keydown(get.document.activeElement, "ArrowUp");
    assert.equal(get.document.activeElement, buttons.at(-1));
    get.keydown(get.document.activeElement, "Home");
    assert.equal(get.document.activeElement, buttons[0]);
    get.keydown(get.document.activeElement, "Escape");
    assert.equal(pinSettings.open, false);
    assert.equal(options.open, true);
    assert.equal(get.document.activeElement, summary);
    get.keydown(summary, "Escape");
    assert.equal(options.open, false);
    assert.equal(get.document.activeElement, options.querySelector("summary"));
    assert.deepEqual(requests.map(request => request.route), ["/api/state"]);
});

test("section keyboard and overflow keep the active section reachable without a backend action", async (t) => {
    const { get, requests } = await httpUi(t);
    const initial = requests.length;
    const tabs = get("fields").querySelector(".tabs");
    get("tab-general").focus();
    get("tab-general").events.keydown({ key: "End" });
    const active = get("fields").querySelectorAll("[role=tab]").find(tab => tab.getAttribute("aria-selected") === "true");
    assert.equal(get.document.activeElement, active);
    // Explicit fake measurements exercise the algorithm only, not browser layout.
    const currentTabs = get("fields").querySelector(".tabs");
    currentTabs.clientWidth = 160;
    currentTabs.scrollWidth = 2000;
    get.resize();
    assert.equal(tabs.children[0].id, "tab-general");
    assert.equal(active.hidden, false);
    assert.ok(currentTabs.children.some(tab => tab.hidden));
    assert.equal(get("fields").querySelector(".tab-more").hidden, false);
    assert.equal(get("tab-general").hidden, true);
    const more = get("fields").querySelector(".tab-more");
    more.open = true;
    await more.querySelector(".tab-more-menu").children.find(button => button.textContent === get("tab-general").textContent).click();
    assert.equal(get("tab-general").getAttribute("aria-selected"), "true");
    assert.equal(get("tab-general").hidden, false);
    assert.equal(fieldControl(get, "/timezone").value, example.timezone);
    assert.equal(get.document.activeElement, get("tab-general"));
    assert.equal(requests.length, initial);
});

test("host fallback reports missing resize observation and dialogs without relaxing security", async (t) => {
    const { get, requests } = await httpUi(t, example, { resizeObserver: false, dialogs: false });
    assert.match(get("save-hint").textContent, /resize observation is unavailable/);
    await get("commands").click();
    assert.match(get("messages").textContent, /does not support dialogs/);
    assert.equal(requests.length, 1);
});

test("list Apply preserves duplicate values and unknown properties while Cancel discards list intent only", async (t) => {
    const { get, file, server } = await httpUi(t, { ...example, future: { keep: true } });
    search(get, "/scope/blocked_domains");
    await fieldControl(get, "/scope/blocked_domains").click();
    get("item-input").value = "duplicate.example.invalid";
    await get("add-item").click();
    get("item-input").value = "duplicate.example.invalid";
    await get("add-item").click();
    await get("items-form").events.submit();
    const values = server.binding.snapshot().fields.find(field => field.pointer === "/scope/blocked_domains").value;
    assert.deepEqual(values, ["customer.example.invalid", "duplicate.example.invalid", "duplicate.example.invalid"]);
    assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")).scope, example.scope);
    await fieldControl(get, "/scope/blocked_domains").click();
    await get("items-list").children[0].children[0].click();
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
        search(get, "/todo/evidence_lists");
        await fieldControl(get, "/todo/evidence_lists").click();
        assert.equal(get("items-dialog").open, true);
        assert.equal(get("items-repair").hidden, false);
        assert.match(get("items-repair").textContent, /not a list.*replacement.*Apply.*Cancel/);
        assert.match(get("apply-items").textContent, /Replace/);
        assert.equal(get("items-list").children.length, 0);
        get("item-input").value = "Discard this replacement";
        await get("add-item").click();
        assert.deepEqual(server.binding.snapshot().fields.find(field => field.pointer === "/todo/evidence_lists").value, invalid);
        assert.equal(server.binding.snapshot().dirty, false);
        await get("cancel-items").click();
        assert.equal(get("items-dialog").open, false);
        assert.deepEqual(server.binding.snapshot().fields.find(field => field.pointer === "/todo/evidence_lists").value, invalid);
        assert.equal(await fs.readFile(file, "utf8"), original);
        assert.deepEqual(requests.map(request => request.route), ["/api/state"]);
        await fieldControl(get, "/todo/evidence_lists").click();
        assert.equal(get("items-list").children.length, 0);
        get("item-input").value = example.todo.evidence_lists[0];
        await get("add-item").click();
        get("item-input").value = example.todo.evidence_lists[0];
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
    search(get, "/todo/evidence_lists");
    await fieldControl(get, "/todo/evidence_lists").click();
    get("item-input").value = "Unadded list";
    get("item-input").events.input();
    search(get, "timezone");
    await chooseView(get, "Changes");
    await get("preview").click();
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
    search(get, "/todo/evidence_lists");
    await fieldControl(get, "/todo/evidence_lists").click();
    get("item-input").value = "Retain me";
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
    search(get, "/todo/evidence_list_aliases");
    const area = fieldControl(get, "/todo/evidence_list_aliases");
    area.value = "{ invalid";
    area.events.input();
    search(get, "");
    await get("tab-general").click();
    await chooseView(get, "Changes");
    await get("preview").click();
    search(get, "/todo/evidence_list_aliases");
    assert.equal(fieldControl(get, "/todo/evidence_list_aliases").value, "{ invalid");
    await fieldControl(get, "/todo/evidence_list_aliases").events.change();
    assert.match(get("messages").textContent, /valid JSON object/);
    assert.equal(get("save").disabled, true);
    assert.equal(server.binding.snapshot().dirty, false);
});

test("schema-invalid object input remains visible until an explicit correction succeeds", async (t) => {
    const { get, server } = await httpUi(t);
    search(get, "/todo/evidence_list_aliases");
    const area = fieldControl(get, "/todo/evidence_list_aliases");
    area.value = '{"Flagged email":"not an array"}';
    await area.events.change();
    assert.ok(server.binding.snapshot().errors.some(error => error.startsWith("/todo/evidence_list_aliases")));
    assert.equal(get("save").disabled, true);
    assert.deepEqual(JSON.parse(fieldControl(get, "/todo/evidence_list_aliases").value), { "Flagged email": "not an array" });
    search(get, "");
    await get("tab-general").click();
    await chooseView(get, "Changes");
    search(get, "/todo/evidence_list_aliases");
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
    search(get, "/delivery/teams/enabled");
    const enabled = fieldControl(get, "/delivery/teams/enabled");
    assert.equal(enabled.type, "checkbox");
    assert.equal(enabled.checked, false);
    const toggle = enabled.parentElement.children[0].children[0];
    toggle.checked = false;
    await toggle.events.change();
    assert.equal(server.binding.snapshot().fields.find(field => field.pointer === "/delivery/teams/enabled").set, false);
    const unset = fieldControl(get, "/delivery/teams/enabled");
    assert.equal(unset.disabled, true);
    assert.match(get("tab-panel").textContent, /not set \(default false\)/);
    const set = unset.parentElement.children[0].children[0];
    set.checked = true;
    await set.events.change();
    const field = server.binding.snapshot().fields.find(field => field.pointer === "/delivery/teams/enabled");
    assert.equal(field.set, true);
    assert.equal(field.value, false);
});

test("Save opens a fresh preview, needs exact approval, and Cancel or Escape keeps the draft", async (t) => {
    const { get, requests, file, server } = await httpUi(t);
    const timezone = fieldControl(get, "/timezone");
    timezone.value = "UTC";
    await timezone.events.change();
    await get("preview").click();
    get("save").focus();
    await get("save").click();
    assert.equal(requests.filter(request => request.route === "/api/preview").length, 2);
    assert.equal(get("confirm-save").disabled, true);
    assert.match(get("save-diff").textContent, /UTC/);
    assert.match(get("issues").textContent, /No issues found/);
    await get("save-form").events.submit();
    assert.equal(requests.filter(request => request.route === "/api/save").length, 0);
    get("reviewed").checked = true;
    get("reviewed").events.change();
    assert.equal(get("confirm-save").disabled, false);
    get("save-dialog").events.cancel();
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

test("native layout exposes accessible dialogs, host themes and narrow-screen rules without storage or new assets", async () => {
    const html = await fs.readFile(path.join(extensionDir, "index.html"), "utf8");
    const css = await fs.readFile(path.join(extensionDir, "style.css"), "utf8");
    const app = await fs.readFile(path.join(extensionDir, "app.js"), "utf8");
    assert.match(html, /class="eyebrow"/);
    assert.match(html, /id="save-dialog" aria-labelledby="save-title"/);
    assert.match(html, /id="items-dialog" aria-labelledby="items-title"/);
    assert.match(html, /id="messages" aria-live="polite"/);
    assert.match(css, /--surface: var\(--background-color-default/);
    assert.match(css, /prefers-color-scheme: dark/);
    assert.match(css, /max-width: 640px/);
    assert.match(css, /position: sticky/);
    assert.doesNotMatch(app, /localStorage|sessionStorage|\/api\/preferences|innerHTML/);
    assert.doesNotMatch(html, /Monaco|monaco|react|yaml-view/);
});

test("panel pins reset in a fresh panel without a preferences request", async (t) => {
    const { get, server, requests } = await httpUi(t);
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
    search(get, "/scan/max_days");
    const number = fieldControl(get, "/scan/max_days");
    assert.equal(number.type, "number");
    number.value = "";
    await number.events.change();
    assert.match(get("messages").textContent, /whole number/);
    search(get, "timezone");
    search(get, "/scan/max_days");
    assert.equal(fieldControl(get, "/scan/max_days").value, "");
    assert.equal(server.binding.snapshot().dirty, false);
    const valid = fieldControl(get, "/scan/max_days");
    valid.value = "31";
    await valid.events.change();
    assert.equal(server.binding.snapshot().fields.find(field => field.pointer === "/scan/max_days").value, 31);
});
