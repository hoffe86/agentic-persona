import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
    applyEdits, describeFields, diffLines, readConfig, resolveConfigPath,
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
    assert.deepEqual(canvas.inputSchema.required, ["configPath"]);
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
    assert.equal(fields.length, 35);
    const blocked = fields.find((f) => f.pointer === "/scope/blocked_domains");
    assert.equal(blocked.set, false);
    assert.equal(blocked.hasDefault, true);
    assert.deepEqual(blocked.default, []);
    assert.equal(fields.find((f) => f.pointer === "/mode").required, true);
    assert.equal(fields.find((f) => f.pointer === "/podcast/speech/region").required, false);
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
        body: body ? JSON.stringify(body) : undefined,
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
