// Per-instance loopback server for the config canvas. Mirrors the hardened
// pattern used by other canvases: random bearer token in the URL fragment,
// Host/Origin checks, strict CSP, JSON-only mutations, bounded bodies and a
// serialized mutation queue. External calls are restricted to metadata pairing.
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import path from "node:path";
import {
    ConfigError, MAX_BYTES, applyEdits, describeFields, diffLines, digest,
    readConfig, saveConfig, serialize, unknownPointers, validateConfig,
} from "./config-io.mjs";
import { createBinding } from "./binding.mjs";

const assets = new Map([
    ["/", ["index.html", "text/html; charset=utf-8"]],
    ["/app.js", ["assets/app.js", "text/javascript; charset=utf-8"]],
    ["/style.css", ["style.css", "text/css; charset=utf-8"]],
    ["/monaco.js", ["assets/monaco.js", "text/javascript; charset=utf-8"]],
    ["/monaco.css", ["assets/monaco.css", "text/css; charset=utf-8"]],
    ["/codicon.ttf", ["assets/codicon.ttf", "font/ttf"]],
    ["/monaco-editor-worker.js", ["assets/monaco-editor-worker.js", "text/javascript; charset=utf-8"]],
    ["/monaco-json-worker.js", ["assets/monaco-json-worker.js", "text/javascript; charset=utf-8"]],
]);

// The configuration schema has one source at the plugin root; the extension loads in place.
export async function loadSchema() {
    return JSON.parse(await fs.readFile(new URL("../../configuration/config.schema.json", import.meta.url), "utf8"));
}

// Drafts live only in this process's memory: private config content is never
// copied into session state or logs.
export async function createStore(file, schema) {
    let disk = await readConfig(file);
    let draft = disk.value ? structuredClone(disk.value) : null;
    let version = 0;
    let reviewed = null;
    let lastBackup = null;
    let queue = Promise.resolve();

    const draftText = () => (draft ? serialize(draft) : disk.text);

    function snapshot() {
        const text = draftText();
        const validation = draft ? validateConfig(draft, schema) : { errors: [], warnings: [] };
        return {
            file, dataDirectory: path.dirname(file), exists: disk.exists, version, parseError: disk.parseError,
            fields: draft ? describeFields(draft, schema) : [],
            unknown: draft ? unknownPointers(draft, schema) : [],
            errors: validation.errors, warnings: validation.warnings,
            dirty: Boolean(draft) && (!disk.exists || serialize(draft) !== serialize(disk.value)),
            hash: digest(text), backup: lastBackup, ...(draft ? { text } : {}),
        };
    }

    function mutate(operation, input, metadata, guard) {
        const task = queue.then(async () => {
            if (!input || input.version !== version)
                throw new ConfigError("draft_conflict", "Another view changed this draft. Reload before editing.", 409);
            guard?.();
            if (operation === "metadata") {
                reviewed = null;
                if (!draft) throw new ConfigError("parse_error", "Fix the JSON file first, then reload.", 409);
                if (metadata) {
                    draft.onedrive_folder = { ...draft.onedrive_folder, drive_id: metadata.drive_id, item_id: metadata.item_id };
                    draft.onedrive_web_folder = metadata.webUrl;
                } else {
                    delete draft.onedrive_folder;
                    delete draft.onedrive_web_folder;
                }
            } else if (operation === "catalog") {
                if (!draft) throw new ConfigError("parse_error", "Fix the JSON file first, then reload.", 409);
                // Resolve and consume the opaque intent inside the same serialized
                // boundary as the leaf edit. A queued Apply cannot bless a new base.
                const resolved = metadata();
                const next = applyEdits(draft, [{ op: "set", keys: resolved.keys, value: resolved.value }], schema);
                resolved.consume();
                draft = next;
                reviewed = null;
            } else if (operation === "edit") {
                if (!draft) throw new ConfigError("parse_error", "Fix the JSON file first, then reload.", 409);
                draft = applyEdits(draft, input.edits, schema);
                reviewed = null;
            } else if (operation === "discard") {
                disk = await readConfig(file);
                draft = disk.value ? structuredClone(disk.value) : null;
                reviewed = null;
            } else if (operation === "preview") {
                reviewed = { version, hash: digest(draftText()) };
                const original = disk.exists ? disk.text : "", modified = draftText();
                return { ...snapshot(), diff: diffLines(original, modified), diffText: { original, modified } };
            } else if (operation === "save") {
                if (!draft) throw new ConfigError("parse_error", "Nothing valid to save.", 409);
                const text = draftText();
                if (input.reviewedHash !== digest(text) || reviewed?.version !== version || reviewed?.hash !== input.reviewedHash)
                    throw new ConfigError("preview_changed", "Preview the latest diff before saving.", 409);
                const { errors } = validateConfig(draft, schema);
                if (errors.length) throw new ConfigError("invalid", "Resolve validation errors before saving.", 422);
                const saved = await saveConfig(file, text, disk.exists ? disk.revision : null);
                lastBackup = saved.backup;
                disk = await readConfig(file);
                draft = structuredClone(disk.value);
                reviewed = null;
            } else throw new ConfigError("not_found", "Unknown operation.", 404);
            version += 1;
            return snapshot();
        });
        queue = task.then(() => undefined, () => undefined);
        return task;
    }

    return {
        snapshot,
        mutate: (operation, input, guard) => {
            if (operation === "metadata" || operation === "catalog") throw new ConfigError("readonly", "Only the metadata resolver can apply metadata intents.");
            return mutate(operation, input, undefined, guard);
        },
        oneDriveBinding: () => structuredClone(draft?.onedrive_folder),
        setOneDrive: (expectedVersion, metadata, guard) => mutate("metadata", { version: expectedVersion }, metadata, guard),
        setCatalogList: (input, resolve, guard) => mutate("catalog", input, resolve, guard),
        async status() {
            const current = await readConfig(file);
            const state = snapshot();
            const stale = disk.exists !== current.exists ||
                (disk.exists && (current.revision.hash !== disk.revision.hash || current.revision.mtimeMs !== disk.revision.mtimeMs));
            return { exists: state.exists, dirty: state.dirty, stale, parseError: state.parseError,
                errorCount: state.errors.length, warningCount: state.warnings.length, backup: state.backup };
        },
    };
}

async function readBody(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BYTES * 2) throw new ConfigError("request_too_large", "Request too large.", 413);
        chunks.push(chunk);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
    catch { throw new ConfigError("invalid_json", "Expected a JSON body."); }
}

export async function startServer(store, options) {
    const binding = createBinding(store, options);
    const token = randomBytes(32).toString("hex");
    const cached = new Map(await Promise.all([...assets].map(async ([route, [name, type]]) =>
        [route, { data: await fs.readFile(new URL(`./${name}`, import.meta.url)), type }])));
    let origin;
    const server = createServer(async (req, res) => {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Referrer-Policy", "no-referrer");
        // Monaco's built-in UI glyphs include data images, not remote resources.
        res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; font-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'");
        const json = (status, data) => {
            res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
            res.end(JSON.stringify(data));
        };
        try {
            if (req.headers.host !== new URL(origin).host || (req.headers.origin && req.headers.origin !== origin))
                throw new ConfigError("forbidden", "Origin rejected.", 403);
            const url = new URL(req.url, origin);
            if (req.method === "GET" && cached.has(url.pathname)) {
                const asset = cached.get(url.pathname);
                res.writeHead(200, { "Content-Type": asset.type });
                res.end(asset.data);
                return;
            }
            if (req.headers.authorization !== `Bearer ${token}`)
                throw new ConfigError("unauthorized", "Reopen the canvas to obtain access.", 401);
            if (req.method === "GET" && url.pathname === "/api/state") json(200, binding.snapshot());
            else if (req.method === "POST" && /^\/api\/(edit|discard|preview|save)$/.test(url.pathname)) {
                if (!/^application\/json(;|$)/.test(req.headers["content-type"] ?? ""))
                    throw new ConfigError("invalid_content_type", "Expected application/json.", 415);
                const input = await readBody(req);
                json(200, await binding.mutate(url.pathname.slice(5), input));
            } else if (req.method === "POST" && /^\/api\/mailbox\/(open|connections|connect|browse|more|cancel)$/.test(url.pathname)) {
                if (!/^application\/json(;|$)/.test(req.headers["content-type"] ?? ""))
                    throw new ConfigError("invalid_content_type", "Expected application/json.", 415);
                json(200, await binding.mailboxAction(url.pathname.slice(13), await readBody(req)));
            } else if (req.method === "POST" && /^\/api\/tenants\/(list|cancel)$/.test(url.pathname)) {
                if (!/^application\/json(;|$)/.test(req.headers["content-type"] ?? ""))
                    throw new ConfigError("invalid_content_type", "Expected application/json.", 415);
                json(200, await binding.tenantAction(url.pathname.slice(13), await readBody(req)));
            } else if (req.method === "POST" && /^\/api\/folders\/(validate-local|use-local|connections|roots|children|select|confirm|refresh|local-links|cancel|cancel-online)$/.test(url.pathname)) {
                if (!/^application\/json(;|$)/.test(req.headers["content-type"] ?? ""))
                    throw new ConfigError("invalid_content_type", "Expected application/json.", 415);
                json(200, await binding.action(url.pathname.slice(13), await readBody(req)));
            } else throw new ConfigError("not_found", "Route not found.", 404);
        } catch (error) {
            json(error instanceof ConfigError ? error.status : 500, {
                error: error instanceof ConfigError ? error.code : "unexpected",
                message: error instanceof ConfigError ? error.message : "Operation failed. The file on disk was not changed by this request.",
            });
        }
    });
    server.requestTimeout = 10_000;
    server.headersTimeout = 10_000;
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    origin = `http://127.0.0.1:${server.address().port}`;
    return {
        url: `${origin}/#${token}`,
        origin,
        token,
        binding,
        async close() {
            binding.close();
            server.closeIdleConnections?.();
            await new Promise((resolve) => server.close(() => resolve()));
        },
    };
}
