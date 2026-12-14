// Daily Briefing config canvas: optional editor for one bound DATA config.json.
// Wiring only; file rules live in config-io.mjs and HTTP rules in server.mjs.
// The canvas never starts a briefing, agenda, podcast, To Do or Teams operation.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { joinSession, createCanvas, CanvasError } from "@microsoft/copilot-sdk/extension";
import manifest from "./extension.json" with { type: "json" };
import { ConfigError, resolveOpenConfigPath } from "./config-io.mjs";
import { createStore, loadSchema, startServer } from "./server.mjs";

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
        try { return await stores.get(instance(ctx).file).status(); }
        catch (error) { throw toCanvasError(error); }
    },
    validate: async (ctx) => {
        const state = stores.get(instance(ctx).file).snapshot();
        return { parseError: state.parseError, errors: state.errors, warnings: state.warnings };
    },
};

async function open(ctx) {
    try {
        const existing = instances.get(ctx.instanceId);
        const file = await resolveOpenConfigPath(ctx, pluginRoot, existing?.file);
        if (existing && existing.file === file) return { title: "Daily Briefing configuration", url: existing.server.url };
        if (existing) await close(ctx);
        schemaPromise ??= loadSchema();
        let store = stores.get(file);
        if (!store) {
            store = await createStore(file, await schemaPromise);
            stores.set(file, store);
        }
        const server = await startServer(store);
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
    if (![...instances.values()].some((other) => other.file === entry.file)) stores.delete(entry.file);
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
