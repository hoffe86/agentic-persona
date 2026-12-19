// Daily Briefing config canvas: optional editor for the DATA config.json.
// Wiring only; file rules live in server/config-io.mjs and HTTP rules in server/server.mjs.
// The canvas never starts a briefing, agenda, podcast, To Do or Teams operation.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { joinSession, createCanvas, CanvasError } from "@microsoft/copilot-sdk/extension";
import manifest from "./extension.json" with { type: "json" };
import { ConfigError } from "./server/config-io.mjs";
import { resolveDataConfig } from "./server/data-location.mjs";
import { createStore, loadSchema, startServer } from "./server/server.mjs";

const pluginRoot = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const [declaration] = manifest.canvases;
const stores = new Map();    // resolved config path -> store (shared by panels)
const instances = new Map(); // instanceId -> { file, server }
let schemaPromise;

function toCanvasError(error) {
    if (error instanceof CanvasError) return error;
    if (error instanceof ConfigError) return new CanvasError(error.code, error.message);
    return new CanvasError("config_canvas_failed", "The config canvas could not complete the request.");
}

function instance(ctx) {
    const entry = instances.get(ctx.instanceId);
    if (!entry) throw new CanvasError("not_open", "Open the canvas first.");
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
        if (existing) return { title: "Daily Briefing configuration", url: existing.server.url };
        const file = await resolveDataConfig(pluginRoot);
        schemaPromise ??= loadSchema();
        const schema = await schemaPromise;
        if (!stores.has(file)) {
            stores.set(file, createStore(file, schema).catch((error) => { stores.delete(file); throw error; }));
        }
        const store = await stores.get(file);
        const server = await startServer(store, { session: ctx.session });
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
    // Keep shared drafts while any panel remains.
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
