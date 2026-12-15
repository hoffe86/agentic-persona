import path from "node:path";
import { randomUUID } from "node:crypto";
import { ConfigError, resolveConfigPath, localDataConfigPath } from "./config-io.mjs";
import { createOneDrive } from "./onedrive.mjs";

// One external operation per shared store, including cancelled/timed-out calls
// still settling in the SDK (the SDK has no public abort argument).
const active = new WeakMap();

export function createBinding(initialStore, { session, pluginRoot, getStore, timeoutMs = 60_000 } = {}) {
    let store = initialStore;
    let bindingRevision = randomUUID();
    let selectionRevision = 0;
    let local;
    let closed = false;
    let operation;
    let cloudStatus = "Not refreshed. Legacy URLs are stored, not verified.";
    let observedVersion = store.snapshot().version;
    const cloud = createOneDrive(session);
    const stale = () => { throw new ConfigError("selection_stale", "The binding, draft or selection changed. Start again.", 409); };
    function checkInput(input) {
        sync();
        if (closed || input?.bindingRevision !== bindingRevision || input?.version !== store.snapshot().version ||
            input?.selectionRevision !== selectionRevision) stale();
    }
    function invalidate() {
        operation?.cancel();
        selectionRevision++;
        cloud.reset();
    }
    function snapshot() {
        sync();
        return { ...store.snapshot(), bindingRevision, selectionRevision, cloudStatus };
    }
    function sync() {
        if (observedVersion !== store.snapshot().version) {
            invalidate();
            observedVersion = store.snapshot().version;
            cloudStatus = "Draft changed / not refreshed. Choose the connection again.";
        }
    }
    async function lookup(input, task) {
        checkInput(input);
        const owner = store;
        if (active.has(owner)) throw new ConfigError("metadata_busy", "A metadata operation is still active for this DATA folder.", 409);
        const revision = bindingRevision;
        const version = owner.snapshot().version;
        const selection = selectionRevision;
        let cancelled = false;
        let rejectCancel;
        const interrupted = new Promise((_, reject) => { rejectCancel = reject; });
        const cancel = () => {
            cancelled = true;
            rejectCancel(new ConfigError("metadata_cancelled", "Metadata lookup cancelled. Nothing was saved.", 409));
        };
        const check = () => {
            if (cancelled || closed || revision !== bindingRevision || version !== owner.snapshot().version || selection !== selectionRevision) stale();
        };
        const lease = { cancel };
        operation = lease;
        active.set(owner, lease);
        let timer;
        const work = Promise.resolve().then(() => task(check));
        const release = () => {
            if (active.get(owner) === lease) active.delete(owner);
            if (operation === lease) operation = undefined;
        };
        work.then(release, release);
        try {
            const result = await Promise.race([work, interrupted, new Promise((_, reject) => {
                timer = setTimeout(() => {
                    cancelled = true;
                    reject(new ConfigError("metadata_timeout", "Metadata lookup timed out after 60 seconds. No retry was made.", 504));
                }, timeoutMs);
            })]);
            check();
            return result;
        } catch (error) {
            if (revision === bindingRevision && selection === selectionRevision)
                cloudStatus = "Failed / not refreshed. Saved configuration is unchanged.";
            throw error;
        } finally { clearTimeout(timer); }
    }
    return {
        snapshot,
        get file() { return store.snapshot().file; },
        status: () => store.status(),
        close() { closed = true; invalidate(); },
        async mutate(action, input) {
            checkInput(input);
            if (action !== "preview") invalidate();
            const owner = store;
            const expected = { ...input, selectionRevision };
            const result = await owner.mutate(action, input, () => checkInput(expected));
            if (store !== owner) stale();
            observedVersion = result.version;
            if (action !== "preview")
                cloudStatus = action === "save" ? "Saved. Stored URLs do not prove sync or access; refresh explicitly when needed." :
                    "Draft changed / not refreshed. Choose the connection again.";
            return { ...result, bindingRevision, selectionRevision, cloudStatus };
        },
        async action(action, input) {
            checkInput(input);
            if (action === "cancel") {
                invalidate();
                local = undefined;
                cloudStatus = "Cancelled / not refreshed.";
                return snapshot();
            }
            if (action === "validate-local") {
                const file = await resolveConfigPath(localDataConfigPath(input.directory), pluginRoot);
                checkInput(input);
                local = { handle: randomUUID(), file };
                return { ...snapshot(), local: { handle: local.handle, directory: path.dirname(file) } };
            }
            if (action === "use-local") {
                if (!local || input.handle !== local.handle) stale();
                if (store.snapshot().dirty && input.dirtyChoice !== "discard")
                    throw new ConfigError("dirty_draft", "Preview and Save first, or explicitly Discard and use; Cancel keeps this binding.", 409);
                if (typeof getStore !== "function") throw new ConfigError("rebind_unavailable", "DATA rebinding is unavailable.");
                const next = await getStore(local.file);
                checkInput(input);
                // Discard the old shared draft only with an explicit choice.
                if (store.snapshot().dirty) {
                    const discarded = await store.mutate("discard", input, () => checkInput(input));
                    observedVersion = discarded.version;
                    checkInput({ ...input, version: discarded.version });
                }
                invalidate();
                store = next;
                observedVersion = store.snapshot().version;
                bindingRevision = randomUUID();
                local = undefined;
                cloudStatus = "Not refreshed. Existing configuration loaded; nothing copied or moved.";
                return snapshot();
            }
            if (action === "local-links") {
                invalidate();
                const expected = { ...input, selectionRevision };
                await store.setOneDrive(input.version, null, () => checkInput(expected));
                observedVersion = store.snapshot().version;
                cloudStatus = "Local links selected in draft. Preview and Save to keep this change.";
                return snapshot();
            }
            if (action === "select") {
                if (active.has(store)) throw new ConfigError("metadata_busy", "Wait for the active metadata operation.", 409);
                const result = cloud.select(input.handle);
                selectionRevision++;
                return { ...snapshot(), ...result };
            }
            const result = await lookup(input, async (check) => {
                let result;
                if (action === "connections") result = await cloud.connections(check);
                else if (action === "roots") result = await cloud.roots(input.handle, check);
                else if (action === "children") result = await cloud.children(input.handle, check);
                else if (action === "confirm") {
                    if (input.correspond !== true) throw new ConfigError("pair_confirmation", "Confirm that these folders correspond.");
                    result = await cloud.confirm(check);
                } else if (action === "refresh") result = await cloud.refresh(input.handle, store.oneDriveBinding(), check);
                else throw new ConfigError("not_found", "Unknown metadata operation.", 404);
                check();
                return result;
            });
            checkInput(input);
            if (action === "confirm" || action === "refresh") {
                await store.setOneDrive(input.version, result, () => checkInput(input));
                observedVersion = store.snapshot().version;
                cloudStatus = "Resolved in draft. Preview and Save. Correspondence is your confirmation, not proof of sync or access.";
                selectionRevision++;
                return snapshot();
            }
            cloudStatus = "Metadata loaded; not paired or saved.";
            selectionRevision++;
            return { ...snapshot(), ...result };
        },
    };
}
