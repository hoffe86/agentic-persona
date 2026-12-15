import React, { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import {
    FluentProvider, webLightTheme, webDarkTheme, Button, Input, Textarea, Select, Field,
    Checkbox, Tag, TagGroup, InteractionTag, InteractionTagPrimary,
    Tab, TabList, Tooltip,
    Accordion, AccordionItem, AccordionHeader, AccordionPanel, Menu, MenuTrigger, MenuPopover,
    MenuList, MenuItem, MenuItemRadio, Popover, PopoverTrigger, PopoverSurface,
    Overflow, OverflowItem, useIsOverflowItemVisible, useOverflowMenu, useOverflowVisibility,
    Badge, Spinner, Link,
} from "@fluentui/react-components";
import { createModel } from "./model.mjs";
import { readHostTheme } from "./theme.mjs";
import { Icon, Modal, ConnectionPicker, ItemPicker, ItemBrowser } from "./picker-controls.jsx";
import { catalogSource } from "../shared/catalog-sources.mjs";
import { CodeEditor } from "./code-editor.jsx";
import { TimezoneCombobox } from "./timezone-combobox.jsx";
import { TenantPicker } from "./tenant-picker.jsx";

function useHostTheme() {
    const read = () => readHostTheme(document, matchMedia("(prefers-color-scheme: dark)"), webLightTheme, webDarkTheme);
    const [theme, setTheme] = useState(read);
    useEffect(() => {
        const media = matchMedia("(prefers-color-scheme: dark)");
        const update = () => {
            const next = readHostTheme(document, media, webLightTheme, webDarkTheme);
            setTheme(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
        };
        const observer = new MutationObserver(update);
        observer.observe(document.documentElement, { attributes: true });
        observer.observe(document.body, { attributes: true });
        observer.observe(document.head, { subtree: true, childList: true, characterData: true });
        media.addEventListener("change", update);
        window.addEventListener("load", update);
        return () => { observer.disconnect(); media.removeEventListener("change", update); window.removeEventListener("load", update); };
    }, []);
    return theme;
}

function SectionCard({ id, headingId, title, children }) {
    return <section id={id} className="subsection" aria-labelledby={headingId}>
        <h3 id={headingId} className="subsection-heading">{title}</h3>
        <div className="subsection-body">{children}</div>
    </section>;
}

function Help({ field }) {
    const [visible, setVisible] = useState(false);
    useEffect(() => {
        if (!visible) return;
        const dismiss = event => {
            if (event.key === "Escape") setVisible(false);
        };
        document.addEventListener("keydown", dismiss);
        return () => document.removeEventListener("keydown", dismiss);
    }, [visible]);
    return <Tooltip content={field.description} relationship="description"
        visible={visible} onVisibleChange={(_, data) => setVisible(data.visible)} showDelay={0}>
        <Button size="small" appearance="subtle" className="help-button" aria-label={`Help for ${field.keys.join(".")}`}
            icon={<Icon name="help" />}
            onClick={() => setVisible(!visible)} onBlur={() => setVisible(false)}
            onKeyDown={event => { if (event.key === "Escape") { setVisible(false); event.preventDefault(); event.stopPropagation(); } }} />
    </Tooltip>;
}

const defaultLabel = f => f.required ? "required — not set" : f.hasDefault
    ? `not set (default ${JSON.stringify(f.default)})` : "not set (feature off or host default)";
const controlId = field => `field-${field.keys.join("-")}`;
const fieldErrors = (errors, field) => errors.filter(e => e.startsWith(`${field.pointer}:`) || e.startsWith(`${field.pointer}/`));

function FieldEditor({ m, field, theme }) {
    const codeRef = useRef(null);
    const id = controlId(field), hint = `${id}-hint`;
    const pending = m.pending.get(field.pointer);
    const raw = field.set ? field.value : "";
    const text = pending?.text ?? (field.type === "object" && field.set ? JSON.stringify(raw, null, 2) : String(raw ?? ""));
    const problems = fieldErrors(m.state.errors, field);
    const common = { id, "aria-describedby": [field.description && hint, problems.length && `${id}-errors`].filter(Boolean).join(" ") || undefined,
        "aria-invalid": problems.length ? true : undefined };
    const status = pending ? "Unapplied" : field.readonly ? "Read-only" : field.set ? "Set" : "Not set";
    const statusHint = pending ? "This input has not been applied to the draft."
        : !field.set ? defaultLabel(field) : field.readonly ? "This value comes from the accepted online folder metadata."
            : "This value is set in the configuration draft.";
    let editor;
    const source = catalogSource(field.keys);
    const destination = catalogSource(field.keys, "chat")?.metadataOnly;
    if (destination) {
        editor = <div className="destination-control">
            <Input {...common} value={!field.set ? "Self-chat (default)" : typeof raw === "object" && raw
                ? `${raw.type}: ${raw.display_name ?? raw.chat_id ?? raw.channel_id ?? "Invalid destination"}` : "Invalid destination"} readOnly />
            <div className="action-row">{["chat", "channel"].map(variant => <Button key={variant} id={`${id}-${variant}`}
                disabled={m.busy || m.hasPending()} onClick={() => m.openItems(field, { variant, browse: true, openerId: `${id}-${variant}` })}>
                Choose {variant}…</Button>)}
                <Button id={`${id}-self`} disabled={!field.set || m.busy || m.hasPending()} onClick={() => m.useSelfChat(field)}>Use self-chat</Button>
            </div>
        </div>;
    } else if (field.readonly) editor = <Input {...common} value={String(raw ?? "")} readOnly />;
    else if (field.enum || field.type === "boolean") {
        const choices = field.type === "boolean" ? [true, false] : field.enum;
        editor = <Select {...common} value={text} onChange={(_, data) => m.commit(field, data.value)}>
            {(!field.required || !field.set) && <option value="" disabled={field.required}>{field.required ? "Choose a value" : defaultLabel(field)}</option>}
            {choices.map(choice => <option key={String(choice)} value={String(choice)}>{String(choice)}</option>)}
        </Select>;
    } else if (field.type === "array") {
        const values = Array.isArray(raw) ? raw : [];
        editor = <div className="list-control"><TagGroup className="tags" aria-label={field.keys.join(".")}>
            {!values.length && <span className="muted">No items yet.</span>}
            {values.map((item, index) => <Tag key={index} className="tag" tabIndex={0} title={m.itemLabel(item)}>{m.itemLabel(item)}</Tag>)}
            <Button {...common} className="tag-add" aria-label={`Edit ${field.keys.join(".")}`} aria-haspopup="dialog"
                aria-controls="items-dialog" onClick={() => m.openItems(field)}>+</Button>
        </TagGroup></div>;
    } else {
        const events = {
            onChange: (event, data) => m.remember(field, data.value, event.target.validity?.badInput),
            onBlur: event => { if (m.pending.has(field.pointer)) m.commit(field, event.target.value, event.target.validity?.badInput); },
            onKeyDown: event => {
                if (event.key === "Enter" && field.type !== "object") {
                    event.preventDefault(); m.commit(field, event.target.value, event.target.validity?.badInput);
                }
            },
        };
        editor = field.type === "object" ? <CodeEditor ref={codeRef} id={id} label={field.keys.join(".")}
            value={text} theme={theme} readOnly={false} disabled={m.busy} active={m.view === "fields"}
            onChange={value => m.remember(field, value)}
            onBlur={value => { if (m.pending.has(field.pointer)) m.commit(field, value); }}>
            <Textarea {...common} {...events} value={text} rows={6} spellCheck={false} />
        </CodeEditor>
            : <Input {...common} {...events} value={text} type={field.type === "integer" ? "number" : "text"}
                {...(field.type === "integer" ? { step: "1", min: "0" } : {})} spellCheck={false} />;
        if (source) editor = <div className="catalog-field">{editor}<Button id={`${id}-pick`}
            aria-haspopup="dialog" aria-controls="catalog-connections-dialog" disabled={m.busy || m.hasPending()}
            onClick={() => m.openItems(field, { browse: true, openerId: `${id}-pick` })}>Choose task list…</Button></div>;
        if (field.pointer === "/timezone") editor = <TimezoneCombobox common={common} events={events} value={text}
            disabled={m.busy} onSelect={zone => m.commit(field, zone)} />;
        if (field.pointer === "/microsoft_tenant_id" || field.pointer === "/podcast/speech/tenant_id")
            editor = <div className="catalog-field">{editor}
                <TenantPicker m={m} id={id} value={text} onSelect={tenant => m.commit(field, tenant)} />
            </div>;
    }
    return <div className={`field${problems.length ? " invalid" : ""}`} data-pointer={field.pointer}>
        <div className="field-head"><Field label={{ children: `${field.keys.at(-1).replaceAll("_", " ")}${field.required ? " *" : ""}`, htmlFor: id,
            onClick: field.type === "object" && !destination && !field.readonly
                ? event => { event.preventDefault(); codeRef.current?.focus(); } : undefined }} />
            {field.description && <Help field={field} />}
            <Tooltip content={statusHint} relationship="description"><Badge tabIndex={0} className="field-status"
                appearance="outline" aria-label={`${field.keys.join(".")}: ${status}`}>{status}</Badge></Tooltip>
            <span className="sr-only">{statusHint}</span>
        </div>
        {field.description && <span id={hint} className="sr-only">{field.description}</span>}
        <span className="path">{field.keys.join(".")}</span>
        {editor}
        {problems.length > 0 && <div id={`${id}-errors`}>{problems.map(problem => <p className="message error" key={problem}>{problem}</p>)}</div>}
    </div>;
}

function SectionMenuItem({ group, label, count, errors, select }) {
    const visible = useIsOverflowItemVisible(group);
    return visible ? null : <MenuItem onClick={() => select(group)}
        aria-label={`${label}, ${count} fields${errors ? `, ${errors} with errors` : ""}`}>
        {label} <Badge className="tab-count">{count}</Badge> {errors > 0 && <Badge className="tab-error" color="danger">!</Badge>}
    </MenuItem>;
}
function SectionOverflow({ sections, select }) {
    const { ref, isOverflowing, overflowCount } = useOverflowMenu();
    const { itemVisibility } = useOverflowVisibility();
    const [open, setOpen] = useState(false);
    const errors = sections.filter(section => itemVisibility[section.group] === false).reduce((sum, section) => sum + section.errors, 0);
    useEffect(() => {
        if (!isOverflowing && open) {
            setOpen(false);
            document.querySelector('[role="tab"][aria-selected="true"]')?.focus();
        }
    }, [isOverflowing, open]);
    return <Menu open={open && isOverflowing} onOpenChange={(_, data) => setOpen(data.open)}><MenuTrigger disableButtonEnhancement>
        <Button ref={ref} className="tab-more" style={{ display: isOverflowing ? undefined : "none" }}
            aria-label={`More sections, ${overflowCount} hidden${errors ? `, ${errors} fields with errors` : ""}`}>
            More <Badge className="tab-count">{overflowCount}</Badge>{errors > 0 && <Badge className="tab-error" color="danger">!</Badge>}
        </Button>
    </MenuTrigger><MenuPopover><MenuList>{sections.map(s => <SectionMenuItem key={s.group} {...s} select={select} />)}</MenuList></MenuPopover></Menu>;
}
function Fields({ m, theme }) {
    const groups = new Map(), query = m.search.trim().toLowerCase();
    const isFolder = field => ["local_output_folder", "onedrive_web_folder", "onedrive_folder"].includes(field.keys[0]);
    for (const field of m.state.fields) {
        const section = isFolder(field) || field.keys.length === 1 ? "general" : field.keys[0];
        const group = section === "scan" ? "general" : ["todo", "mail", "teams"].includes(section) ? "sources" : section;
        if (!groups.has(group)) groups.set(group, []);
        groups.get(group).push(field);
    }
    const folderMatch = "onedrive folder".includes(query);
    const matches = [...groups].map(([group, fields]) => [group, fields.filter(f =>
        `${f.pointer} ${f.description ?? ""}`.toLowerCase().includes(query))])
        .filter(([group, fields]) => fields.length || (group === "general" && folderMatch));
    const active = matches.some(([group]) => group === m.tab) ? m.tab : matches[0]?.[0];
    const select = group => { m.tab = group; m.focusId = `tab-${group}`; m.emit(); };
    const title = value => value === "todo" ? "To Do" : value.split(".").map(p => {
        const text = p.replaceAll("_", " "); return text[0].toUpperCase() + text.slice(1);
    }).join(" / ");
    const sections = matches.map(([group, fields]) => ({ group, fields,
        label: group === "general" ? "Overview" : title(group),
        count: fields.length,
        errors: fields.filter(f => fieldErrors(m.state.errors, f).length).length }));
    const fields = matches.find(([group]) => group === active)?.[1] ?? [];
    const subsections = new Map();
    for (const field of fields) {
        const parent = isFolder(field) ? "onedrive" : field.keys.slice(0, -1).join(".") || active;
        if (!subsections.has(parent)) subsections.set(parent, []);
        subsections.get(parent).push(field);
    }
    if (active === "general" && folderMatch && !subsections.has("onedrive")) subsections.set("onedrive", []);
    return <form id="fields" onSubmit={e => e.preventDefault()} autoComplete="off">
        <div className="tab-bar"><Overflow minimumVisible={1}><TabList className="tabs" aria-label="Configuration sections" selectedValue={active}
            selectTabOnFocus onTabSelect={(_, data) => { m.tab = data.value; m.emit(); }}>
            {sections.map(s => <OverflowItem key={s.group} id={s.group} priority={s.group === active ? 2 : 1}>
                <Tab id={`tab-${s.group}`} value={s.group} aria-controls="tab-panel"
                    aria-label={`${s.label}, ${s.count} field${s.count === 1 ? "" : "s"}${s.errors ? `, ${s.errors} with errors` : ""}`}>
                    <span>{s.label}</span> <Badge className="tab-count">{s.count}</Badge>
                    {s.errors > 0 && <Badge className="tab-error" color="danger">!</Badge>}
                </Tab>
            </OverflowItem>)}
            <SectionOverflow sections={sections} select={select} />
        </TabList></Overflow></div>
        {active ? <section id="tab-panel" className="group tab-panel" role="tabpanel" aria-labelledby={`tab-${active}`}>
            <h2>{active === "general" ? "Overview" : title(active)}</h2>
            {[...subsections].map(([parent, children], index) => parent === "onedrive"
                ? <SectionCard key={parent} id="folder-panel" headingId="folder-heading" title="OneDrive folder">
                    <div className="action-row"><Button id="choose-online-folder" aria-haspopup="dialog" aria-controls="folder-dialog"
                        disabled={m.busy || m.hasPending() || Boolean(m.state.parseError)} onClick={m.openFolders}>Choose online folder…</Button>
                        <Button id="local-links" disabled={m.busy || m.hasPending()} onClick={m.localLinks}>Use local links (remove OneDrive binding in draft)</Button></div>
                    <p id="cloud-status" role="status">{m.state.cloudStatus ?? ""}</p>
                    <div id="folder-fields">{children.map(f => <FieldEditor key={f.pointer} m={m} field={f} theme={theme} />)}</div>
                </SectionCard>
                : <SectionCard key={parent} headingId={`subsection-${active}-${index}-heading`}
                    title={title(parent === active ? "general" : parent.startsWith(`${active}.`) ? parent.slice(active.length + 1) : parent)}>
                    {children.map(f => <FieldEditor key={f.pointer} m={m} field={f} theme={theme} />)}
                </SectionCard>)}
        </section> : <p>No matching fields.</p>}
    </form>;
}

function MetadataCatalog({ m }) {
    const source = m.list?.source;
    const disabled = m.busy || m.catalogBusy;
    const root = m.catalog?.collections.find(c => c.handle === m.catalog.root);
    const tree = ["folders", "channels"].includes(source?.kind);
    const icon = source?.kind === "rules" ? "rule" : source?.kind === "chats" ? "chat" : source?.kind === "channels" ? "channel" : "list";
    return <section id="mailbox-picker" aria-label="Metadata selection" hidden={!source}>
        <div className="picker-browse-action"><Button id="mailbox-load" disabled={disabled} aria-haspopup="dialog"
            aria-controls="catalog-connections-dialog" onClick={m.openCatalogConnections}>Choose connection…</Button></div>
        <ItemBrowser id="mailbox-tree" label={source?.label ?? "Items"} layout={tree ? "tree" : "list"}
            collection={root} childrenOf={item => m.catalog?.collections.find(c => c.parent === item.handle)}
            selectionMode={source?.single ? "single" : "multiselect"} expanded={[...m.expanded]}
            selected={m.list?.items.flatMap(item => m.pickHandle(item) ? [m.pickHandle(item)] : []) ?? []}
            loadingHandle={m.catalogLoading ?? (m.catalogBusy && !root?.loaded ? root?.handle : null)}
            disabled={disabled} icon={tree && source?.kind === "folders" ? "folder" : icon}
            onExpand={m.expandMailbox} onSelect={m.toggleMailbox}
            onMore={handle => m.catalogRun(() => m.catalogAction("more", { handle }))} />
        <p id="mailbox-status" role={m.catalogError ? "alert" : "status"}>{m.catalogStatus}</p>
    </section>;
}
function OnlineTree({ m }) {
    const collection = result => result && ({ loaded: true, complete: !result.incomplete, notice: result.incomplete ? result.notice : "",
        items: result.folders.map(folder => ({ ...folder, expandable: true })) });
    return <ItemBrowser id="online-folders" label="Online OneDrive folders" selectionMode="single"
        collection={!m.onlineRoots.length && (m.busy || m.folderError) ? null : collection({ folders: m.onlineRoots })}
        childrenOf={item => collection(m.onlineChildren.get(item.handle))}
        expanded={[...m.onlineOpen]} selected={m.selected ? [m.selected.handle] : []}
        disabled={m.busy} loadingHandle={m.loadingFolder} onExpand={m.expandOnline} onSelect={item => m.selectOnline(item.handle)} />;
}
function ListInput({ m }) {
    const invalidList = m.list?.field.type === "array" && m.list.field.set && !Array.isArray(m.list.field.value);
    return <>
        <form id="items-form" hidden={m.list?.source?.metadataOnly} onSubmit={event => { event.preventDefault(); m.applyItems(); }}>
            <p id="items-path">{m.list?.field.pointer}</p>
            <p>{m.list?.source?.single ? "Choose one item, or enter its exact name. Adding an item replaces the current selection."
                : "Select an item to remove it. Use + or Enter to add an item. Repeated values are allowed."} Changes stay in the draft.</p>
            <p id="items-repair" hidden={!invalidList}>The stored value is not a list. Add replacement items, then {m.list?.source ? "Save" : "Apply"} to replace it in the draft. Cancel keeps the original value unchanged.</p>
            <TagGroup id="items-list" className="tags">{m.list?.items.map((item, index) => <InteractionTag key={index}>
                <InteractionTagPrimary type="button" aria-label={`Remove item ${index + 1}: ${m.itemLabel(item)}`} disabled={m.busy || m.catalogBusy}
                    onClick={() => m.removeItem(index)}>{m.itemLabel(item)}</InteractionTagPrimary>
            </InteractionTag>)}</TagGroup>
            <Field label={{ children: "New item", htmlFor: "item-input" }}><div className="action-row">
                <Input id="item-input" disabled={m.busy || m.catalogBusy} value={m.itemText}
                    onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); m.addItem(); } }}
                    onChange={(_, data) => { m.itemText = data.value; m.clearPreview(); m.emit(); }} />
                <Button id="add-item" disabled={m.busy || m.catalogBusy} aria-label="Add item" onClick={m.addItem}>+</Button>
            </div></Field>
        </form>
        <p id="items-error" role="alert">{m.itemsError}</p>
    </>;
}
function Diff({ lines = [] }) {
    return (lines.length ? lines : [{ kind: "same", text: "No changes." }]).map((line, index) =>
        <span key={index} className={`diff-${line.kind}`}>{`${line.kind === "add" ? "+ " : line.kind === "remove" ? "- " : "  "}${line.text}\n`}</span>);
}

export function App({ m }) {
    useSyncExternalStore(m.subscribe, m.snapshot);
    const theme = useHostTheme();
    const [dataOpen, setDataOpen] = useState([]);
    const [commandSearch, setCommandSearch] = useState("");
    const [viewsOpen, setViewsOpen] = useState(false);
    const [optionsOpen, setOptionsOpen] = useState(false);
    const commandRef = useRef(null);
    const toolbarRef = useRef(null);
    useEffect(() => {
        const shell = toolbarRef.current, root = document.documentElement;
        const previous = root.style.scrollPaddingTop;
        const update = () => { root.style.scrollPaddingTop = `${shell.offsetHeight + 16}px`; };
        update();
        const observer = typeof ResizeObserver === "function" ? new ResizeObserver(update) : null;
        observer?.observe(shell);
        return () => { observer?.disconnect(); root.style.scrollPaddingTop = previous; };
    }, []);
    useEffect(() => {
        if (m.focusId && !m.busy && !m.catalogBusy && !m.catalogClosing) {
            document.getElementById(m.focusId)?.focus(); m.focusId = null;
        }
    });
    useEffect(() => {
        const leave = event => { if (m.state?.dirty || m.hasPending()) { event.preventDefault(); event.returnValue = ""; } };
        window.addEventListener("beforeunload", leave);
        return () => window.removeEventListener("beforeunload", leave);
    }, [m]);
    const navigate = next => { m.view = next; setViewsOpen(false); setOptionsOpen(false); m.focusId = "view-title"; m.emit(); };
    const actions = [
        { id: "fields", label: "Fields", run: () => navigate("fields") },
        { id: "changes", label: "Changes", run: () => navigate("changes") },
        { id: "json", label: "JSON", run: () => navigate("json") },
        { id: "preview", label: "Preview diff", run: () => { navigate("changes"); return m.run(m.preview); }, disabled: m.busy || Boolean(m.state?.parseError) },
        { id: "save", label: "Save configuration", run: m.openSave, disabled: m.saveDisabled() },
        { id: "data", label: "Local DATA folder", run: () => { setDataOpen(["data"]); m.focusId = "data-directory"; m.emit(); } },
        { id: "folders", label: "OneDrive folder", run: () => { m.search = ""; m.tab = "general"; m.view = "fields"; m.focusId = "choose-online-folder"; m.emit(); } },
        { id: "reload", label: m.discardArmed ? "Discard unsaved changes?" : "Reload from disk", run: m.reload, disabled: m.busy },
        { id: "discard-input", label: "Discard unapplied input", run: () => { m.pending.clear(); m.clearPreview(); m.emit(); }, disabled: m.busy || !m.pending.size },
    ];
    const action = item => <Button key={item.id} disabled={Boolean(item.disabled)} aria-pressed={m.view === item.id}
        onClick={() => { if (m.dialog === "command") m.close(); return item.run(); }}>{item.label}</Button>;
    const s = m.state;
    return <FluentProvider theme={theme} className="canvas" aria-busy={m.busy}>
        <Link className="skip" href="#main">Skip to configuration</Link>
        <header><div className="eyebrow">DAILY BRIEFING / CONFIGURATION</div><h1>Daily Briefing configuration</h1>
            <p className="muted"><code>config.json</code> is the source of truth.</p>
            <div id="summary" className="summary" aria-live="polite">{s && [s.exists ? "Existing configuration" : "New configuration",
                s.dirty ? "Unsaved draft" : "Saved snapshot", `${s.errors.length} errors`, `${s.warnings.length} warnings`,
                ...(m.hasPending() ? ["Unapplied input"] : [])]
                .map(text => <Badge key={text} appearance="outline">{text}</Badge>)}</div>
            <span id="state" className="muted" role="status">{s ? [s.exists ? "Loaded from disk" : "New file (not yet created)", s.dirty && "unsaved changes",
                s.errors.length > 0 && `${s.errors.length} error(s)`, s.warnings.length > 0 && `${s.warnings.length} warning(s)`,
                s.backup && `last backup ${s.backup}`].filter(Boolean).join(" · ") : "Loading configuration…"}</span>
        </header>
        <div ref={toolbarRef} className="toolbar-shell"><div className="toolbar" role="region" aria-label="Configuration toolbar">
            <Input id="search" className="search" type="search" aria-label="Find a field" aria-controls="fields"
                contentBefore={<Icon name="search" />} placeholder="Find a field…" value={m.search}
                onChange={(_, data) => { m.search = data.value; m.view = "fields"; m.emit(); }} />
            <Menu open={viewsOpen} onOpenChange={(_, data) => { setViewsOpen(data.open); if (data.open) setOptionsOpen(false); }}>
                <MenuTrigger disableButtonEnhancement><Button id="views" className="toolbar-icon" aria-label="Views" title="Views" icon={<Icon name="views" />} /></MenuTrigger>
                <MenuPopover className="views-panel"><MenuList id="view-actions" checkedValues={{ view: [m.view] }}>
                    {actions.slice(0, 3).map(item => <MenuItemRadio key={item.id} name="view" value={item.id} onClick={item.run}>{item.label}</MenuItemRadio>)}
                </MenuList></MenuPopover>
            </Menu>
            <Button id="commands" className="toolbar-icon" aria-label="Commands" title="Commands" aria-haspopup="dialog"
                icon={<Icon name="commands" />} onClick={() => { setOptionsOpen(false); setCommandSearch(""); m.open("command"); m.focusId = "command-search"; m.emit(); }} />
            <Popover open={optionsOpen} onOpenChange={(event, data) => {
                setOptionsOpen(data.open);
                if (data.open) setViewsOpen(false);
                else if (event.type === "keydown" && event.key === "Escape") { m.focusId = "options"; m.emit(); }
            }}
                positioning={{ position: "below", align: "end" }}>
                <PopoverTrigger disableButtonEnhancement><Button id="options" className="toolbar-icon" aria-label="More options"
                    title="More options" icon={<Icon name="options" />} /></PopoverTrigger>
                <PopoverSurface id="options-panel" className="options-panel" aria-label="More options" data-open={optionsOpen}>
                    <div id="secondary-actions">{actions.filter(a => ["reload", "preview"].includes(a.id)).map(item =>
                        <Button key={item.id} id={item.id} disabled={Boolean(item.disabled)} onClick={() => { setOptionsOpen(false); return item.run(); }}>{item.label}</Button>)}</div>
                    <Accordion collapsible id="pin-settings" className="pin-settings"><AccordionItem value="pins"><AccordionHeader>Pin actions to toolbar</AccordionHeader><AccordionPanel collapseMotion={{ unmountOnExit: false }}>
                        <p>Pins last only while this panel is open. Save is always visible.</p>
                        <div id="pin-actions">{actions.filter(a => a.id !== "save").map(item => <div key={item.id} className="pin-row">
                            <span>{item.label}</span><Button aria-label={`${m.pins.has(item.id) ? "Unpin" : "Pin"} ${item.label}`}
                                onClick={() => { m.pins.has(item.id) ? m.pins.delete(item.id) : m.pins.add(item.id); m.emit(); }}>{m.pins.has(item.id) ? "Unpin" : "Pin"}</Button>
                        </div>)}</div>
                    </AccordionPanel></AccordionItem></Accordion>
                </PopoverSurface>
            </Popover>
            <Button id="save" className="primary-action" appearance="primary" aria-haspopup="dialog" disabled={m.saveDisabled()} onClick={m.openSave}>Save configuration…</Button>
            <div id="pinned" className="pinned action-row" role="group" aria-label="Pinned actions" hidden={!m.pins.size}>{actions.filter(a => m.pins.has(a.id)).map(action)}</div>
        </div><p id="save-hint" className="muted">Save opens fresh checks and the exact diff for approval.</p></div>
        <main id="main">
            <Accordion id="data-panel" className="group data-group" collapsible openItems={dataOpen} onToggle={(_, data) => setDataOpen(data.openItems)}>
                <AccordionItem value="data"><AccordionHeader className="data-heading">Local DATA folder</AccordionHeader><AccordionPanel className="data-body" collapseMotion={{ unmountOnExit: false }}>
                    <section aria-label="Local DATA folder"><p id="file">{s?.file}</p>
                        <Field label={{ children: "Absolute local DATA folder (Windows or macOS)", htmlFor: "data-directory" }}>
                            <Input id="data-directory" value={m.localText} spellCheck={false} onChange={(_, data) => {
                                m.localText = data.value; m.localHandle = null; m.localStatus = ""; m.emit();
                            }} /></Field>
                        <div className="action-row"><Button id="validate-local" disabled={!s || m.busy} onClick={m.validateLocal}>Validate</Button>
                            <Button id="use-local" disabled={!m.localHandle || m.busy} onClick={() => m.useLocal()}>Use</Button>
                            <Button id="discard-use-local" disabled={!m.localHandle || m.busy} onClick={() => m.useLocal("discard")}>Discard unsaved changes and use</Button></div>
                        <p id="local-selection" role="status">{m.localStatus}</p>
                        <p className="muted">To keep edits, Save configuration before Use. No files are copied or moved. Scheduled callers and OneDrive sync are not changed.</p>
                    </section>
                </AccordionPanel></AccordionItem>
            </Accordion>
            <p className="notice">Edits stay in a session draft. Only an approved Save writes the file. This canvas never runs a briefing, agenda or podcast, creates tasks or sends Teams messages.</p>
            <section id="messages" role="status" aria-live="polite">{m.message && <p className="message">{m.message}</p>}</section>
            {!s && m.busy && <Spinner label="Loading configuration" />}
            <h2 id="view-title" tabIndex={-1}>{m.view === "fields" ? "Fields" : m.view === "json" ? "JSON" : "Changes"}</h2>
            <section id="form-view" aria-label="Configuration fields" hidden={m.view !== "fields"}>
                {s && !s.parseError && <Fields m={m} theme={theme} />}
            </section>
            <section id="changes-view" aria-label="Change review" hidden={m.view !== "changes"}>
                <p>Changes from the disk snapshot. Approval is separate in Save configuration.</p>
                <section id="diff" hidden={!m.diff}><CodeEditor id="diff-body" label="Configuration diff" theme={theme}
                    value={m.diffText?.modified ?? ""} original={m.diffText?.original ?? ""}
                    active={m.view === "changes" && Boolean(m.diffText)}>
                    <pre id="diff-body" tabIndex={0} aria-label="Configuration diff"><Diff lines={m.diff ?? []} /></pre>
                </CodeEditor></section>
            </section>
            <section id="json-view" aria-label="Configuration JSON" hidden={m.view !== "json"}>
                <p>Read-only configuration draft. Use Fields to edit. Unapplied input is not included.</p>
                <CodeEditor id="json-body" label="Configuration JSON (read-only)" theme={theme}
                    value={s?.text ?? ""} active={m.view === "json" && Boolean(s)}>
                    <pre id="json-body" tabIndex={0} aria-label="Configuration JSON (read-only)">{s?.text ?? ""}</pre>
                </CodeEditor>
            </section>
            <section id="unknown" hidden={!s?.unknown.length}><h2>Unsupported properties (preserved unchanged)</h2>
                <ul id="unknown-list">{s?.unknown.map(pointer => <li key={pointer}><code>{pointer}</code></li>)}</ul></section>
        </main>
        <ConnectionPicker m={m} name="folder" title="OneDrive connections" connections={m.connections} busy={m.busy}
            closing={m.picker?.closing} error={m.folderError} onRefresh={m.findConnections} onChoose={m.connectOnline}
            onCancel={m.cancelFolders} refreshId="find-connections" listId="connections" errorId="folder-error" cancelId="cancel-folders" />
        <ItemPicker m={m} name="folder-tree" title="Choose OneDrive folder" connection={m.connectionName}
            description={<p>Local folder to match: <code>{s?.fields.find(f => f.pointer === "/local_output_folder" && f.set)?.value ?? s?.dataDirectory}</code></p>}
            label="Folders" refreshId="refresh-folder" refreshDisabled={m.busy || !m.connectionHandle} onRefresh={m.refreshFolder}
            loading={m.busy && !m.onlineRoots.length} closing={m.picker?.closing} onCancel={m.cancelFolders}
            onSave={m.confirmPair} cancelId="cancel-folder-tree" saveId="confirm-pair" saveDisabled={m.busy || !m.selected}
            error={m.folderError} errorId="folder-tree-error" footer={<>
                <p id="selected-folder">{m.selected ? `${m.selected.name} — ${m.selected.webUrl}` : ""}</p>
                <p className="muted">Save pairs the selected online folder with the local folder in this draft. It does not verify sync or write config.json; Save configuration remains separate.</p>
            </>}><OnlineTree m={m} /></ItemPicker>
        <ConnectionPicker m={m} name="catalog-connections" title={`${m.list?.source?.label ?? "Metadata"} connections`}
            connections={m.catalogConnections} busy={m.catalogBusy} closing={m.catalogClosing} error={m.catalogError}
            onRefresh={m.loadMailbox} onChoose={m.connectMailbox} onCancel={m.cancelCatalogConnections}
            refreshId="catalog-refresh-connections" listId="mailbox-connections" errorId="catalog-connection-error" cancelId="catalog-cancel-connections" />
        {m.list?.source ? <ItemPicker m={m} name="items" title={m.list.source.title} connection={m.catalogConnectionName}
            before={<ListInput m={m} />} label={m.list.source.label} refreshId="catalog-refresh-items"
            refreshDisabled={m.busy || m.catalogBusy || !m.catalogConnection} onRefresh={m.refreshMailbox}
            loading={m.catalogBusy && !m.catalog?.collections.find(collection => collection.handle === m.catalog.root)?.loaded}
            closing={m.catalogClosing} onCancel={m.closeItems}
            onSave={m.applyItems} cancelId="cancel-items" saveId="apply-items"
            saveLabel={m.list.field.type === "array" && m.list.field.set && !Array.isArray(m.list.field.value) ? "Replace and save to draft" : "Save"}
            saveDisabled={m.busy || m.catalogBusy || (m.list.source.metadataOnly && !m.list.items.some(item => m.pickHandle(item)))}
            footer={<p className="muted">Save changes only the configuration draft. Save configuration remains separate.</p>}>
            <MetadataCatalog m={m} />
        </ItemPicker> : <Modal m={m} name="items" title={m.list ? `Edit ${m.list.field.keys.at(-1).replaceAll("_", " ")}` : "Edit list"} close={m.closeItems} actions={<>
            <Button id="cancel-items" onClick={() => m.closeItems()}>Cancel</Button>
            <Button id="apply-items" className="primary-action" appearance="primary" disabled={m.busy || m.catalogBusy} onClick={m.applyItems}>
                {m.list?.field.set && !Array.isArray(m.list.field.value) ? "Replace with list in draft" : "Apply to draft"}</Button></>}>
            <ListInput m={m} /><MetadataCatalog m={m} />
        </Modal>}
        <Modal m={m} name="save" title="Save configuration" close={m.closeSave} actions={<>
            <Button id="cancel-save" onClick={m.closeSave}>Cancel</Button>
            <Button id="confirm-save" className="primary-action" appearance="primary" disabled={m.confirmDisabled()} onClick={m.save}>Save configuration</Button></>}>
            <form id="save-form" onSubmit={event => { event.preventDefault(); m.save(); }}>
                <h3>Configuration checks</h3><ul id="issues">{(m.issues.length ? m.issues : ["No issues found."]).map((text, i) => <li key={i}>{text}</li>)}</ul>
                <h3>Changes from disk snapshot</h3><CodeEditor id="save-diff" label="Configuration diff to save" theme={theme}
                    value={m.saveText?.modified ?? ""} original={m.saveText?.original ?? ""}
                    active={m.dialog === "save" && Boolean(m.saveText)}>
                    <pre id="save-diff" tabIndex={0} aria-label="Configuration diff to save"><Diff lines={m.saveDiff} /></pre>
                </CodeEditor>
                <Checkbox id="reviewed" label="I reviewed this exact draft and approve saving it." checked={m.reviewed}
                    disabled={m.busy || m.hasPending() || m.saveIdentity !== m.identity() || Boolean(s?.errors.length)}
                    onChange={(_, data) => m.approve(data.checked === true)} />
                <p id="confirm-hint" role="status">{m.saveHint}</p>
            </form>
        </Modal>
        <Modal m={m} name="command" title="Commands" close={m.close}>
            <Field label={{ children: "Find a canvas action", htmlFor: "command-search" }}><Input id="command-search" type="search"
                value={commandSearch} onChange={(_, data) => setCommandSearch(data.value)} onKeyDown={event => {
                    if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
                    const buttons = [...commandRef.current.querySelectorAll("button:not(:disabled)")];
                    if (!buttons.length) return;
                    event.preventDefault(); buttons[event.key === "ArrowDown" ? 0 : buttons.length - 1].focus();
                }} /></Field>
            <p>Canvas actions only. No briefing or cloud lookup runs from navigation.</p>
            <div id="command-results" ref={commandRef} role="group" aria-label="Available commands" onKeyDown={event => {
                const buttons = [...event.currentTarget.querySelectorAll("button:not(:disabled)")], index = buttons.indexOf(event.target);
                const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: buttons.length - 1 }[event.key];
                if (next !== undefined && buttons.length) { event.preventDefault(); buttons[(next + buttons.length) % buttons.length].focus(); }
            }}>{actions.filter(a => a.label.toLowerCase().includes(commandSearch.trim().toLowerCase())).map(action)}</div>
            <p id="command-empty" hidden={actions.some(a => a.label.toLowerCase().includes(commandSearch.trim().toLowerCase()))}>No matching commands.</p>
        </Modal>
    </FluentProvider>;
}

const token = location.hash.slice(1);
history.replaceState(null, "", location.pathname);
const model = createModel((...args) => fetch(...args), token);
createRoot(document.getElementById("root")).render(<App m={model} />);
void model.start();
