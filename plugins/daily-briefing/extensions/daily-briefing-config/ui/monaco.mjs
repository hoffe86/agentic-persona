import { editor } from "monaco-editor/editor/editor.api.js";
// Register editor services before the JSON contribution initializes them.
import "monaco-editor/features/register.all.js";
import { jsonDefaults } from "monaco-editor/language/json/monaco.contribution.js";

self.MonacoEnvironment = {
    getWorker(_module, label) {
        return new Worker(label === "json" ? "/monaco-json-worker.js" : "/monaco-editor-worker.js");
    },
};
jsonDefaults.setDiagnosticsOptions({
    validate: true, allowComments: false, trailingCommas: "error", enableSchemaRequest: false, schemas: [],
});

export { editor };
