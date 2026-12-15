import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { monacoTheme } from "./theme.mjs";

let loading;
function loadMonaco() {
    if (!loading) loading = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "/monaco.js";
        script.onload = () => window.BriefingMonaco?.editor ? resolve(window.BriefingMonaco)
            : reject(new Error("Monaco did not initialize."));
        script.onerror = () => reject(new Error("Monaco could not be loaded."));
        document.head.append(script);
    });
    return loading;
}

// The original control remains available until local Monaco is ready.
export const CodeEditor = forwardRef(function CodeEditor({
    id, label, value, original, theme, active = true, readOnly = true, disabled = false, onChange, onBlur, children,
}, ref) {
    const host = useRef(null), instance = useRef(null), current = useRef(null), updating = useRef(false);
    const [ready, setReady] = useState(false), [error, setError] = useState("");
    current.current = { value, original, theme, readOnly, disabled, onChange, onBlur };
    useImperativeHandle(ref, () => ({ focus() {
        if (instance.current) instance.current.control.focus();
        else document.getElementById(id)?.focus();
    } }), [id]);
    useEffect(() => {
        if (!active) return;
        let closed = false, owned;
        loadMonaco().then(monaco => {
            if (closed) return;
            const latest = current.current;
            const models = [], listeners = [];
            owned = { models, listeners };
            const applyTheme = () => {
                monaco.editor.defineTheme("daily-briefing", monacoTheme(current.current.theme, document));
                monaco.editor.setTheme("daily-briefing");
            };
            applyTheme();
            const options = {
                ariaLabel: label, theme: "daily-briefing", automaticLayout: true, minimap: { enabled: false },
                scrollBeyondLastLine: false, tabSize: 2, tabFocusMode: true, wordWrap: "on",
                readOnly: latest.readOnly || latest.disabled, domReadOnly: latest.readOnly || latest.disabled,
                fontFamily: latest.theme.fontFamilyMonospace, fontSize: 13, padding: { top: 12, bottom: 12 },
            };
            const modified = monaco.editor.createModel(latest.value, "json");
            models.push(modified);
            let control;
            if (latest.original !== undefined) {
                const before = monaco.editor.createModel(latest.original, "json");
                models.push(before);
                control = monaco.editor.createDiffEditor(host.current, {
                    ...options, renderSideBySide: false, originalEditable: false, enableSplitViewResizing: false,
                    originalAriaLabel: "Configuration on disk", modifiedAriaLabel: label,
                });
                owned.control = control;
                control.setModel({ original: before, modified });
            } else {
                control = monaco.editor.create(host.current, { ...options, model: modified });
                owned.control = control;
                listeners.push(control.onDidChangeModelContent(() => {
                    if (!closed && !updating.current && !current.current.readOnly && !current.current.disabled)
                        current.current.onChange?.(control.getValue());
                }));
                listeners.push(control.onDidBlurEditorWidget(() => {
                    if (!closed && !current.current.readOnly && !current.current.disabled)
                        current.current.onBlur?.(control.getValue());
                }));
            }
            instance.current = { control, modified, before: models[1], applyTheme };
            setReady(true);
            control.layout();
        }).catch(() => {
            if (closed) return;
            owned?.listeners.forEach(listener => listener.dispose());
            owned?.control?.dispose();
            owned?.models.forEach(model => model.dispose());
            owned = null; instance.current = null;
            setError("Code editor unavailable. Use the plain-text control below; your draft is unchanged.");
            setReady(false);
        });
        return () => {
            closed = true; instance.current = null;
            owned?.listeners.forEach(listener => listener.dispose());
            owned?.control?.dispose();
            owned?.models.forEach(model => model.dispose());
            setReady(false);
        };
    }, [active, label]);
    useEffect(() => {
        const live = instance.current;
        if (!live) return;
        updating.current = true;
        try {
            if (live.modified.getValue() !== value) live.modified.setValue(value);
            if (live.before && live.before.getValue() !== original) live.before.setValue(original);
        } finally { updating.current = false; }
    }, [value, original]);
    useEffect(() => {
        const live = instance.current;
        if (!live) return;
        live.control.updateOptions({ readOnly: readOnly || disabled, domReadOnly: readOnly || disabled,
            fontFamily: theme.fontFamilyMonospace });
        live.applyTheme();
    }, [theme, readOnly, disabled]);
    return <div className={`code-view${readOnly ? "" : " code-input"}`}>
        {error && <p role="alert">{error}</p>}
        <div ref={host} id={`${id}-editor`} className="code-editor" hidden={!active}
            aria-label={label} data-ready={ready} />
        <div hidden={ready && active}>{children}</div>
    </div>;
});
