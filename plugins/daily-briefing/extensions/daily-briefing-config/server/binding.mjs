import path from "node:path";
import { randomUUID } from "node:crypto";
import { ConfigError, resolveConfigPath, localDataConfigPath } from "./config-io.mjs";
import { createOneDrive } from "../services/onedrive.mjs";
import { createMailbox } from "../services/mailbox.mjs";
import { listTenants } from "../services/tenants.mjs";

// One external operation per canonical config path (from resolveConfigPath),
// independent of panel/store-cache lifetime. Keep cancelled/timed-out calls
// until SDK settlement; remove settled entries rather than retain DATA paths.
const active = new Map();

export function createBinding(initialStore, { session, pluginRoot, getStore, timeoutMs = 60_000 } = {}) {
    let store = initialStore;
    let bindingRevision = randomUUID();
    let selectionRevision = 0;
    let local;
    let closed = false;
    let operation;
    let mailboxLookup;
    let tenantLookup;
    let cloudStatus = "Not refreshed. Legacy URLs are stored, not verified.";
    let observedVersion = store.snapshot().version;
    const cloud = createOneDrive(session);
    const mailbox = createMailbox(session);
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
        mailbox.reset();
    }
    function snapshot() {
        sync();
        return { ...store.snapshot(), bindingRevision, selectionRevision, cloudStatus };
    }
    function catalogBase() {
        const { version, hash, dataDirectory } = store.snapshot();
        return { version, bindingRevision, selectionRevision, hash, dataDirectory };
    }
    function sync() {
        if (observedVersion !== store.snapshot().version) {
            invalidate();
            observedVersion = store.snapshot().version;
            cloudStatus = "Draft changed / not refreshed. Choose the connection again.";
        }
    }
    async function lookup(input, task, { updateCloudStatus = false } = {}) {
        checkInput(input);
        const owner = store;
        const key = owner.snapshot().file;
        if (active.has(key)) throw new ConfigError("metadata_busy", "A metadata operation is still active for this DATA folder.", 409);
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
        active.set(key, lease);
        let timer;
        const work = Promise.resolve().then(() => task(check));
        const release = () => {
            if (active.get(key) === lease) active.delete(key);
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
            if (updateCloudStatus && revision === bindingRevision && selection === selectionRevision)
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
            if (input.catalog !== undefined) {
                if (action !== "edit") stale();
                const owner = store;
                const result = await owner.setCatalogList(input, () => mailbox.resolve(input), () => {
                    checkInput(input);
                    mailbox.check(mailbox.assert(input.catalog.generation), catalogBase());
                    if (active.has(owner.snapshot().file)) throw new ConfigError("metadata_busy", "Wait for the active metadata operation before applying.", 409);
                });
                if (store !== owner) stale();
                invalidate();
                observedVersion = result.version;
                cloudStatus = "Draft changed / not refreshed. Choose the connection again.";
                return { ...result, bindingRevision, selectionRevision, cloudStatus };
            }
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
        // Tenant lookup is metadata only: it never changes DATA, the draft or revisions.
        async tenantAction(action, input) {
            if (Object.keys(input ?? {}).some(key => !["version", "bindingRevision", "selectionRevision"].includes(key)))
                throw new ConfigError("catalog_invalid", "Only revision fields are accepted.", 422);
            checkInput(input);
            if (action === "cancel") {
                if (tenantLookup) operation?.cancel();
                return {};
            }
            const marker = {};
            try {
                return await lookup(input, check => { tenantLookup = marker; return listTenants(session, check); });
            } finally { if (tenantLookup === marker) tenantLookup = undefined; }
        },
        async mailboxAction(action, input) {
            checkInput(input);
            const allowed = ["version", "bindingRevision", "selectionRevision", "generation",
                ...(action === "open" ? ["field"] : ["connect", "browse", "more"].includes(action) ? ["handle"] : [])];
            if (Object.keys(input).some(key => !allowed.includes(key)))
                throw new ConfigError("catalog_invalid", "Only mailbox catalog handles and revision fields are accepted.", 422);
            // Catalog traffic is not a OneDrive selection and never increments
            // config/binding/selection revisions or changes DATA.
            if (action === "cancel") {
                mailbox.assert(input.generation);
                if (mailboxLookup) operation?.cancel();
                mailbox.reset();
                return {};
            }
            if (action === "open") {
                if (active.has(store.snapshot().file)) throw new ConfigError("metadata_busy", "A metadata operation is still active for this DATA folder.", 409);
                return mailbox.open(input.field, catalogBase());
            }
            const catalog = mailbox.assert(input.generation);
            const marker = {};
            try {
                return await lookup(input, async check => {
                    mailboxLookup = marker;
                    const valid = () => { check(); mailbox.check(catalog, catalogBase()); };
                    valid();
                    if (action === "connections") return mailbox.connections(input.generation, valid);
                    if (action === "connect") return mailbox.connect(input.generation, input.handle, valid);
                    if (action === "browse") return mailbox.browse(input.generation, input.handle, undefined, valid);
                    if (action === "more") {
                        if (!input.handle) stale();
                        return mailbox.browse(input.generation, undefined, input.handle, valid);
                    }
                    throw new ConfigError("not_found", "Unknown mailbox operation.", 404);
                });
            } catch (error) {
                if (["metadata_timeout", "metadata_cancelled", "selection_stale"].includes(error.code)) mailbox.reset();
                throw error;
            } finally { if (mailboxLookup === marker) mailboxLookup = undefined; }
        },
        async action(action, input) {
            checkInput(input);
            if (action === "cancel" || action === "cancel-online") {
                invalidate();
                if (action === "cancel") local = undefined;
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
                if (active.has(store.snapshot().file)) throw new ConfigError("metadata_busy", "Wait for the active metadata operation.", 409);
                const result = cloud.select(input.handle);
                mailbox.reset();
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
            }, { updateCloudStatus: true });
            checkInput(input);
            if (action === "confirm" || action === "refresh") {
                await store.setOneDrive(input.version, result, () => checkInput(input));
                observedVersion = store.snapshot().version;
                mailbox.reset();
                cloudStatus = "Resolved in draft. Preview and Save. Correspondence is your confirmation, not proof of sync or access.";
                selectionRevision++;
                return snapshot();
            }
            cloudStatus = "Metadata loaded; not paired or saved.";
            mailbox.reset();
            selectionRevision++;
            return { ...snapshot(), ...result };
        },
    };
}
