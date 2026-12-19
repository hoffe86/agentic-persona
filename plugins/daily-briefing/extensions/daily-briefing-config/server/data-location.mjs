// Keep selection in sync with the skills' Resolve-BriefingDataPath.
import os from "node:os";
import { ConfigError, localDataConfigPath, resolveConfigPath } from "./config-io.mjs";

const FOLDER = "Daily Briefing";

// Preserve the base for localDataConfigPath to check before path normalization.
export function dataFolder({ env = process.env, platform = process.platform, home = os.homedir() } = {}) {
    if (platform === "win32") {
        const base = env.LOCALAPPDATA;
        if (!base?.trim()) throw new ConfigError("data_unavailable", "LOCALAPPDATA is not set.");
        if (!/^[A-Za-z]:[\\/]/.test(base) || /\s$/.test(base))
            throw new ConfigError("path_invalid", "LOCALAPPDATA must be an absolute local path without surrounding whitespace.");
        return `${base}\\${FOLDER}`;
    }
    if (platform === "darwin") {
        if (!home?.trim()) throw new ConfigError("data_unavailable", "The home directory is unavailable.");
        if (!home.startsWith("/")) throw new ConfigError("path_invalid", "The home directory must be absolute.");
        return `${home}/Library/Application Support/${FOLDER}`;
    }
    throw new ConfigError("data_unavailable", "This platform has no standard DATA folder.");
}

export async function resolveDataConfig(pluginRoot, options) {
    return resolveConfigPath(localDataConfigPath(dataFolder(options)), pluginRoot, { allowMissingDirectory: true });
}
