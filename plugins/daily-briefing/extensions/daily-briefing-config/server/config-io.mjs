// Pure helpers and guarded file I/O for the Daily Briefing config canvas.
// Nothing here logs; callers never receive config values in error messages.
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import path from "node:path";
import { URL } from "node:url";

export const MAX_BYTES = 256 * 1024;

export class ConfigError extends Error {
    constructor(code, message, status = 400) {
        super(message);
        this.code = code;
        this.status = status;
    }
}

export function digest(text) {
    return createHash("sha256").update(text, "utf8").digest("hex");
}

function normalizePathInput(input) {
    if (typeof input !== "string") return input;
    const value = input.trim();
    const quote = value[0];
    return value.length >= 2 && (quote === '"' || quote === "'") && value.at(-1) === quote
        ? value.slice(1, -1).trim() : value;
}

// Host-native path semantics in production; both standard path dialects can
// be checked offline without Windows APIs or access to user DATA.
export function localDataConfigPath(directory, paths = path) {
    directory = normalizePathInput(directory);
    if (typeof directory !== "string" || !paths.isAbsolute(directory) || /^[\\/]{2}/.test(directory) ||
        /(^|[\\/])\.{1,2}([\\/]|$)/.test(directory) ||
        (paths.sep === "\\" && paths.parse(directory).root.length === 1))
        throw new ConfigError("path_invalid", "DATA must be an absolute local folder without traversal.");
    return paths.join(directory, "config.json");
}

function isInside(child, parent) {
    const relative = path.relative(parent, child);
    return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function rejectGitRoot(directory) {
    try { await fs.lstat(path.join(directory, ".git")); }
    catch (error) {
        if (error.code === "ENOENT") return;
        throw new ConfigError("path_invalid", "The DATA folder cannot be inspected.");
    }
    throw new ConfigError("path_invalid", "DATA must live outside Git repositories.");
}

// Check from the root down, before resolving or creating anything through a link.
async function dataDirectory(directory, allowMissing) {
    const root = path.parse(directory).root;
    let existing = root;
    await rejectGitRoot(root);
    for (const part of directory.slice(root.length).split(path.sep)) {
        const next = path.join(existing, part);
        let info;
        try { info = await fs.lstat(next); }
        catch (error) {
            if (error.code !== "ENOENT") throw new ConfigError("path_invalid", "The DATA folder cannot be inspected.");
            if (!allowMissing) throw new ConfigError("path_invalid", "The DATA directory does not exist.");
            break;
        }
        if (info.isSymbolicLink() || !info.isDirectory())
            throw new ConfigError("path_invalid", "DATA must use local directories without symbolic links or junctions.");
        await rejectGitRoot(next);
        existing = next;
    }
    try { return path.join(await fs.realpath(existing), path.relative(existing, directory)); }
    catch { throw new ConfigError("path_invalid", "The DATA folder cannot be inspected."); }
}

async function configFileInfo(file) {
    const info = await fs.lstat(file);
    if (info.isSymbolicLink()) throw new ConfigError("path_invalid", "Symbolic links are not supported.");
    if (!info.isFile()) throw new ConfigError("path_invalid", "config.json is not a regular file.");
    return info;
}

export async function resolveConfigPath(input, pluginRoot, { allowMissingDirectory = false } = {}) {
    input = normalizePathInput(input);
    if (typeof input !== "string" || !input.trim())
        throw new ConfigError("path_invalid", "configPath must be an absolute path to config.json.");
    if (/^(\\\\|\/\/)/.test(input))
        throw new ConfigError("path_invalid", "Network (UNC) paths are not supported.");
    if (!path.isAbsolute(input))
        throw new ConfigError("path_invalid", "configPath must be absolute.");
    const requested = path.resolve(input);
    if (path.basename(requested).toLowerCase() !== "config.json")
        throw new ConfigError("path_invalid", "Only a file named config.json can be edited.");
    const directory = await dataDirectory(path.dirname(requested), allowMissingDirectory);
    const file = path.join(directory, "config.json");
    try { await configFileInfo(file); }
    catch (error) {
        if (error instanceof ConfigError) throw error;
        if (error.code !== "ENOENT") throw new ConfigError("path_invalid", "config.json cannot be inspected.");
    }
    const root = await fs.realpath(pluginRoot).catch(() => path.resolve(pluginRoot));
    if (isInside(file, root))
        throw new ConfigError("path_invalid", "The private config must live in DATA, not inside the plugin.");
    return file;
}

async function ensureDirectory(directory) {
    try { await fs.mkdir(directory, { recursive: true, mode: 0o700 }); }
    catch { throw new ConfigError("write_failed", "The DATA folder could not be created; nothing was written.", 500); }
    if (path.relative(await dataDirectory(directory, false), directory))
        throw new ConfigError("path_invalid", "The DATA folder resolves to another location; nothing was written.");
}

export async function readConfig(file) {
    await dataDirectory(path.dirname(file), true);
    let raw;
    let info;
    try {
        info = await configFileInfo(file);
        if (info.size > MAX_BYTES) throw new ConfigError("too_large", "config.json is larger than 256 KiB.", 413);
        raw = await fs.readFile(file, "utf8");
    } catch (error) {
        if (error instanceof ConfigError) throw error;
        if (error.code === "ENOENT") return { exists: false, text: "", revision: null, value: {}, parseError: null };
        throw new ConfigError("read_failed", "config.json cannot be read.", 500);
    }
    const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
    const revision = { hash: digest(raw), mtimeMs: info.mtimeMs, size: info.size };
    try {
        const value = JSON.parse(text);
        if (!value || typeof value !== "object" || Array.isArray(value))
            return { exists: true, text, revision, value: null, parseError: "The top level must be a JSON object." };
        return { exists: true, text, revision, value, parseError: null };
    } catch (error) {
        const position = /position (\d+)/.exec(error.message)?.[1];
        return { exists: true, text, revision, value: null,
            parseError: position ? `Not valid JSON (near character ${position}).` : "Not valid JSON." };
    }
}

function typeOk(value, expected) {
    if (expected === "integer") return Number.isInteger(value);
    if (expected === "object") return value !== null && typeof value === "object" && !Array.isArray(value);
    if (expected === "array") return Array.isArray(value);
    return typeof value === expected;
}

const escapePointer = (name) => name.replace(/~/g, "~0").replace(/\//g, "~1");

// Mirrors configuration/validate_config.py: value-free messages, unknown properties are warnings.
export function validateConfig(value, schema) {
    const errors = [];
    const warnings = [];
    function walk(item, node, pointer) {
        if (node.type && !typeOk(item, node.type)) { errors.push(`${pointer || "/"}: expected ${node.type}`); return; }
        if (node.oneOf && node.oneOf.filter(branch => validateConfig(item, branch).errors.length === 0).length !== 1)
            errors.push(`${pointer}: must match exactly one supported shape`);
        if (node.enum && !node.enum.includes(item)) errors.push(`${pointer}: not an allowed value`);
        if (typeof item === "string") {
            if (item.length < (node.minLength ?? 0)) errors.push(`${pointer}: must not be empty`);
            if (node.pattern && !new RegExp(node.pattern).test(item)) errors.push(`${pointer}: does not match the required format`);
            if (node.format === "regex") {
                try { new RegExp(item); } catch { errors.push(`${pointer}: not a valid regular expression`); }
            }
            if (node.format === "uri") {
                try {
                    const url = new URL(item);
                    if (!/^https:\/\/[^/?#\\\s]+/.test(item) || !url.hostname || url.username || url.password ||
                        item.split("/")[2].includes("@") || /[\s\\]/.test(item))
                        throw new Error();
                } catch { errors.push(`${pointer}: expected an absolute HTTPS URL without credentials`); }
            }
        }
        if (Number.isInteger(item) && node.minimum !== undefined && item < node.minimum)
            errors.push(`${pointer}: below minimum ${node.minimum}`);
        if (Array.isArray(item) && node.items) item.forEach((entry, index) => walk(entry, node.items, `${pointer}/${index}`));
        if (typeOk(item, "object")) {
            const properties = node.properties ?? {};
            for (const name of node.required ?? []) if (!(name in item)) errors.push(`${pointer}/${name}: required`);
            for (const [name, required] of Object.entries(node.dependentRequired ?? {}))
                if (Object.hasOwn(item, name)) for (const key of required)
                    if (!Object.hasOwn(item, key)) errors.push(`${pointer}/${key}: required`);
            for (const [name, child] of Object.entries(item)) {
                const childPointer = `${pointer}/${escapePointer(name)}`;
                if (node.propertyNames) walk(name, node.propertyNames, childPointer);
                if (Object.hasOwn(properties, name)) walk(child, properties[name], childPointer);
                else if (typeOk(node.additionalProperties, "object")) walk(child, node.additionalProperties, childPointer);
                else if (node.additionalProperties === false) errors.push(`${childPointer}: unsupported property`);
                else if (Object.keys(properties).length) warnings.push(`${childPointer}: unknown property (preserved, not supported)`);
            }
        }
    }
    walk(value, schema, "");
    return { errors, warnings };
}

// Flatten the schema into editable leaves; parent objects are implicit.
export function leaves(schema, prefix = [], parentRequired = true, out = []) {
    for (const [name, node] of Object.entries(schema.properties ?? {})) {
        const keys = [...prefix, name];
        const required = parentRequired && (schema.required ?? []).includes(name);
        if (node.type === "object" && node.properties && !node["x-catalog-atomic"]) leaves(node, keys, required, out);
        else out.push({ keys, node, required });
    }
    return out;
}

function lookup(value, keys) {
    let current = value;
    for (const key of keys) {
        if (!typeOk(current, "object") || !Object.hasOwn(current, key)) return { set: false };
        current = current[key];
    }
    return { set: true, value: current };
}

export function describeFields(value, schema) {
    return leaves(schema).map(({ keys, node, required }) => {
        const found = lookup(value ?? {}, keys);
        return {
            keys, pointer: `/${keys.map(escapePointer).join("/")}`, type: node.type,
            readonly: keys[0] === "onedrive_folder" || keys[0] === "onedrive_web_folder",
            enum: node.enum ?? null, description: node.description ?? "",
            required, hasDefault: Object.hasOwn(node, "default"), default: node.default ?? null,
            set: found.set, value: found.set ? found.value : null,
        };
    });
}

export function unknownPointers(value, schema, prefix = "") {
    const out = [];
    if (!typeOk(value, "object")) return out;
    for (const [name, child] of Object.entries(value)) {
        const pointer = `${prefix}/${escapePointer(name)}`;
        const node = schema.properties?.[name];
        if (!node) out.push(pointer);
        else if (node.type === "object" && node.properties) out.push(...unknownPointers(child, node, pointer));
    }
    return out;
}

function sameKeys(a, b) {
    return a.length === b.length && a.every((key, index) => key === b[index]);
}

// Apply set/unset edits to known leaves only, on a deep clone, so unknown
// properties and key order elsewhere are preserved untouched.
export function applyEdits(value, edits, schema) {
    if (!Array.isArray(edits) || edits.length === 0 || edits.length > 100)
        throw new ConfigError("edit_invalid", "Provide between 1 and 100 edits.");
    const known = leaves(schema);
    const next = structuredClone(value ?? {});
    for (const edit of edits) {
        if (["onedrive_folder", "onedrive_web_folder"].includes(edit?.keys?.[0]))
            throw new ConfigError("readonly", "OneDrive URL and IDs are read-only. Use folder pairing, refresh or local links.");
        if (!edit || !Array.isArray(edit.keys) || !known.some((leaf) => sameKeys(leaf.keys, edit.keys)))
            throw new ConfigError("edit_invalid", "Only supported settings can be edited.");
        const parents = edit.keys.slice(0, -1);
        const last = edit.keys.at(-1);
        if (edit.op === "set") {
            let current = next;
            for (const key of parents) {
                if (!Object.hasOwn(current, key)) current[key] = {};
                if (!typeOk(current[key], "object"))
                    throw new ConfigError("edit_invalid", "A parent setting is not an object; fix it in JSON first.");
                current = current[key];
            }
            current[last] = edit.keys.length === 1 && last === "local_output_folder"
                ? normalizePathInput(edit.value) : structuredClone(edit.value);
        } else if (edit.op === "unset") {
            let current = next;
            for (const key of parents) {
                if (!typeOk(current?.[key], "object")) { current = null; break; }
                current = current[key];
            }
            if (current) delete current[last];
        } else throw new ConfigError("edit_invalid", "Unknown edit operation.");
    }
    if (next.local_output_folder !== value?.local_output_folder) {
        delete next.onedrive_folder;
        delete next.onedrive_web_folder;
    }
    return next;
}

export function serialize(value) {
    return `${JSON.stringify(value, null, 2)}\n`;
}

// Minimal line diff (LCS); config files are small and bounded by MAX_BYTES.
export function diffLines(before, after) {
    const a = before ? before.replace(/\r\n/g, "\n").split("\n") : [];
    const b = after ? after.replace(/\r\n/g, "\n").split("\n") : [];
    if (a.length * b.length > 4_000_000) return [{ kind: "note", text: "File too large for an inline diff." }];
    const table = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i--)
        for (let j = b.length - 1; j >= 0; j--)
            table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    const out = [];
    let i = 0;
    let j = 0;
    while (i < a.length || j < b.length) {
        if (i < a.length && j < b.length && a[i] === b[j]) { out.push({ kind: "same", text: a[i] }); i++; j++; }
        else if (j < b.length && (i >= a.length || table[i][j + 1] >= table[i + 1][j])) { out.push({ kind: "add", text: b[j] }); j++; }
        else { out.push({ kind: "remove", text: a[i] }); i++; }
    }
    return out;
}

function backupName(now) {
    return `config.json.bak-${now.toISOString().replace(/[:.]/g, "-")}`;
}

// Stale-checked, backed-up, atomic replace. Throws conflict when the file
// changed since it was loaded (hash or mtime) or appeared/disappeared.
export async function saveConfig(file, text, expected, now = new Date()) {
    if (Buffer.byteLength(text) > MAX_BYTES) throw new ConfigError("too_large", "Draft is larger than 256 KiB.", 413);
    const directory = path.dirname(file);
    const current = await readConfig(file);
    const stale = () => new ConfigError("stale", "config.json changed on disk since it was loaded. Reload before saving.", 409);
    const unchanged = expected === null
        ? !current.exists
        : current.exists && current.revision.hash === expected.hash && current.revision.mtimeMs === expected.mtimeMs;
    if (!unchanged) throw stale();
    if (!current.exists) await ensureDirectory(directory);
    let backup = null;
    if (current.exists) {
        backup = backupName(now);
        await fs.copyFile(file, path.join(directory, backup), fsConstants.COPYFILE_EXCL);
        await fs.chmod(path.join(directory, backup), 0o600).catch(() => {});
    }
    const temporary = path.join(directory, `.config.json.${randomBytes(6).toString("hex")}.tmp`);
    let handle, failure, warning;
    try {
        handle = await fs.open(temporary, "wx", 0o600);
        try {
            await handle.writeFile(text, "utf8");
            await handle.sync();
        } finally { await handle.close(); }
        if (current.exists) await fs.rename(temporary, file);
        else {
            // Unlike rename, link publishes the complete file only if the destination is still absent.
            try { await fs.link(temporary, file); }
            catch (error) {
                failure = error.code === "EEXIST" ? stale() : new ConfigError("write_failed",
                    "Cannot safely create config.json here. Check hard-link support or use manual JSON setup.", 500);
            }
        }
    } catch {
        failure = new ConfigError("write_failed", "config.json could not be written; the previous file is unchanged.", 500);
    }
    if (handle && (failure || !current.exists)) {
        try { await fs.unlink(temporary); }
        catch (error) {
            if (error.code !== "ENOENT") warning = "A private temporary file in DATA could not be removed.";
        }
    }
    if (failure) {
        if (warning) failure.message += ` ${warning}`;
        throw failure;
    }
    const saved = await readConfig(file);
    return { revision: saved.revision, backup, warning };
}
