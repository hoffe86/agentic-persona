// Daily Briefing config canvas: optional editor for one bound DATA config.json.
// Wiring only; file rules live in server/config-io.mjs and HTTP rules in server/server.mjs.
// The canvas never starts a briefing, agenda, podcast, To Do or Teams operation.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { joinSession, createCanvas, CanvasError } from "@microsoft/copilot-sdk/extension";
import manifest from "./extension.json" with { type: "json" };
import { ConfigError, resolveOpenConfigPath } from "./server/config-io.mjs";
import { createStore, loadSchema, startServer } from "./server/server.mjs";

const pluginRoot = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const [declaration] = manifest.canvases;
const stores = new Map();    // resolved config path -> store (domain-keyed)
const instances = new Map(); // instanceId -> { file, server }
let schemaPromise;

function toCanvasError(error) {
    if (error instanceof CanvasError) return error;
    if (error instanceof ConfigError) return new CanvasError(error.code, error.message);
    return new CanvasError("config_canvas_failed", "The config canvas could not complete the request.");
}

function instance(ctx) {
    const entry = instances.get(ctx.instanceId);
    if (!entry) throw new CanvasError("not_open", "Open the canvas with a configPath first.");
    return entry;
}

const actionHandlers = {
    status: async (ctx) => {
        try { return await instance(ctx).server.binding.status(); }
        catch (error) { throw toCanvasError(error); }
    },
    validate: async (ctx) => {
        const state = instance(ctx).server.binding.snapshot();
        return { parseError: state.parseError, errors: state.errors, warnings: state.warnings };
    },
};

async function open(ctx) {
    try {
        const existing = instances.get(ctx.instanceId);
        const file = await resolveOpenConfigPath(ctx, pluginRoot, existing?.server.binding.file);
        if (existing && existing.server.binding.file === file) return { title: "Daily Briefing configuration", url: existing.server.url };
        if (existing?.server.binding.snapshot().dirty)
            throw new ConfigError("dirty_draft", "Save or discard this panel's draft before opening another DATA folder.", 409);
        if (existing) await close(ctx);
        schemaPromise ??= loadSchema();
        const schema = await schemaPromise;
        const getStore = async (target) => {
            if (!stores.has(target)) stores.set(target, createStore(target, schema));
            return stores.get(target);
        };
        const store = await getStore(file);
        const server = await startServer(store, { session: ctx.session, pluginRoot, getStore });
        instances.set(ctx.instanceId, { file, server });
        const state = store.snapshot();
        return {
            title: "Daily Briefing configuration",
            url: server.url,
            status: state.parseError ? "JSON needs repair" : state.exists ? "Loaded" : "New file",
        };
    } catch (error) {
        throw toCanvasError(error);
    }
}

async function close(ctx) {
    const entry = instances.get(ctx.instanceId);
    if (!entry) return;
    instances.delete(ctx.instanceId);
    await entry.server.close();
    // Keep shared drafts while any panel remains. Rebinding never copies state.
    if (!instances.size) stores.clear();
}

await joinSession({
    canvases: {
        definitions: [
            createCanvas({
                ...declaration,
                actions: declaration.actions.map((action) => ({ ...action, handler: actionHandlers[action.name] })),
                open,
                onClose: close,
            }),
        ],
    },
});
