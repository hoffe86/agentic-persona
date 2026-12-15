// Shared, static metadata-picker contract. These IDs, never paths supplied by
// the canvas, select the server-side allowlisted metadata operations.
const source = (id, keys, kind, title, label, single = false, metadataOnly = false) =>
    Object.freeze({ id, keys: Object.freeze(keys), kind, title, label, single, metadataOnly });

export const catalogSources = Object.freeze({
    excluded_folders: source("excluded_folders", ["mail", "excluded_folders"], "folders", "Exclude mail folders", "Mail folders"),
    notification_folders: source("notification_folders", ["mail", "notification_folders"], "folders", "Choose notification folders", "Mail folders"),
    priority_folders: source("priority_folders", ["mail", "priority_folders"], "folders", "Choose priority folders", "Mail folders"),
    priority_rule_names: source("priority_rule_names", ["mail", "priority_rule_names"], "rules", "Choose priority rules", "Enabled mail rules"),
    "todo.evidence_lists": source("todo.evidence_lists", ["todo", "evidence_lists"], "task-lists", "Choose evidence lists", "Task lists"),
    "todo.target_list": source("todo.target_list", ["todo", "target_list"], "task-lists", "Choose target list", "Task lists", true),
    "delivery.teams.chat": source("delivery.teams.chat", ["delivery", "teams", "destination"], "chats", "Choose Teams chat", "Chats", true, true),
    "delivery.teams.channel": source("delivery.teams.channel", ["delivery", "teams", "destination"], "channels", "Choose Teams channel", "Teams and channels", true, true),
});

export function catalogSource(keys, variant) {
    if (!Array.isArray(keys)) return null;
    return Object.values(catalogSources).find(s =>
        JSON.stringify(s.keys) === JSON.stringify(keys) &&
        (!s.metadataOnly || s.id === `delivery.teams.${variant}`)) ?? null;
}
