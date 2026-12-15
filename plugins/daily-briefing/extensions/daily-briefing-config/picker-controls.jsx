import React, { useLayoutEffect, useRef } from "react";
import {
    Button, Checkbox, Radio, RadioGroup, Spinner, Tree, TreeItem, TreeItemLayout,
    Dialog, DialogSurface, DialogBody, DialogTitle, DialogContent, DialogActions,
} from "@fluentui/react-components";

export function Icon({ name }) {
    const paths = {
        search: <><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4 4" /></>,
        views: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9h18M9 9v11" /></>,
        commands: <path d="m5 7 5 5-5 5M13 17h6" />,
        options: <path d="M4 6h16M4 12h16M4 18h16" />,
        help: <><circle cx="12" cy="12" r="9" /><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17h.01" /></>,
        refresh: <><path d="M20 7v5h-5M4 17v-5h5" /><path d="M6.1 7a7 7 0 0 1 11.6-1L20 9M4 15l2.3 3A7 7 0 0 0 17.9 17" /></>,
        cloud: <path d="M7 18h10a4 4 0 0 0 .7-7.9A6 6 0 0 0 6 9a4.5 4.5 0 0 0 1 9Z" />,
        chevron: <path d="m9 6 6 6-6 6" />,
        folder: <path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10H3Z" />,
        "folder-open": <><path d="M3 16V7a2 2 0 0 1 2-2h5l2 2h7v3" /><path d="M3 19 6 10h16l-3 9Z" /></>,
        list: <><path d="M9 6h11M9 12h11M9 18h11M3 6l1 1 2-3M3 12l1 1 2-3M3 18l1 1 2-3" /></>,
        rule: <><path d="M4 5h16l-6 7v6l-4 2v-8Z" /></>,
        chat: <path d="M4 4h16v13H9l-5 4Z" />,
        channel: <path d="m9 3-3 18M18 3l-3 18M3 9h18M2 15h18" />,
        tenant: <><path d="M4 21V5l8-2v18M12 9h8v12M4 21h16" /><path d="M7 8h2M7 12h2M7 16h2M15 13h2M15 17h2" /></>,
    };
    return <svg className="canvas-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">{paths[name]}</svg>;
}

export function Modal({ m, name, title, close, children, actions, closing = false }) {
    const open = m.dialog === name;
    const opener = useRef(null);
    const wasOpen = useRef(false);
    useLayoutEffect(() => {
        if (open && !wasOpen.current) opener.current = document.activeElement;
        if (!open && wasOpen.current) {
            const old = opener.current;
            const target = old?.isConnected ? old : old?.id ? document.getElementById(old.id) : null;
            (target && !target.disabled ? target : document.getElementById("search"))?.focus();
        }
        wasOpen.current = open;
    }, [open]);
    return <Dialog open={open} unmountOnClose={false} onOpenChange={(_, data) => { if (!data.open) close(); }}>
        <DialogSurface id={`${name}-dialog`} aria-labelledby={`${name}-title`} className="canvas-dialog" data-open={open}>
            <DialogBody className="dialog-body">
                <DialogTitle id={`${name}-title`} action={<Button id={`close-${name === "folder" ? "folders" : name === "command" ? "commands" : name}`}
                    aria-label={`Close ${title.toLowerCase()}`} disabled={closing} onClick={close}>Close</Button>}>{title}</DialogTitle>
                <DialogContent className="dialog-content">{children}</DialogContent>
                {actions && <DialogActions className="dialog-actions">{actions}</DialogActions>}
            </DialogBody>
        </DialogSurface>
    </Dialog>;
}

export function ConnectionPicker({ m, name, title, connections, busy, closing, error, onRefresh, onChoose, onCancel,
    refreshId, listId, errorId, cancelId }) {
    return <Modal m={m} name={name} title={title} close={onCancel} closing={closing}
        actions={<Button id={cancelId} disabled={closing} onClick={onCancel}>Cancel</Button>}>
        <p>Choose an available Microsoft 365 / WorkIQ connection. Only selection metadata is read.</p>
        <section className="picker-section" aria-labelledby={`${name}-heading`}>
            <div className="picker-section-heading"><h3 id={`${name}-heading`}>Connections</h3>
                <Button id={refreshId} icon={<Icon name="refresh" />} disabled={busy || closing}
                    onClick={onRefresh}>Refresh connections</Button></div>
            {busy && <Spinner label="Loading connections" />}
            <div id={listId} className="connection-list" role="group" aria-label="Available connections">
                {connections.map(connection => <Button key={connection.handle} appearance="subtle" disabled={busy || closing}
                    icon={<Icon name="cloud" />} onClick={() => onChoose(connection.handle)}>
                    <span>{connection.name}</span><Icon name="chevron" /></Button>)}
            </div>
        </section>
        <p id={errorId} role="alert">{m.dialog === name ? error : ""}</p>
    </Modal>;
}

export function ItemPicker({ m, name, title, connection, description, before, label, refreshId, refreshDisabled,
    onRefresh, loading, closing, onCancel, onSave, cancelId, saveId, saveDisabled, saveLabel = "Save",
    error, errorId, children, footer }) {
    return <Modal m={m} name={name} title={title} close={onCancel} closing={closing} actions={<>
        <Button id={cancelId} disabled={closing} onClick={onCancel}>Cancel</Button>
        <Button id={saveId} className="primary-action" appearance="primary" disabled={saveDisabled || closing}
            onClick={onSave}>{saveLabel}</Button>
    </>}>
        {connection && <p className="muted">{connection}</p>}
        {description}
        {before}
        <section className="picker-section" aria-labelledby={`${name}-collection-heading`}>
            <div className="picker-section-heading"><h3 id={`${name}-collection-heading`}>{label}</h3>
                <Button id={refreshId} icon={<Icon name="refresh" />} disabled={refreshDisabled || closing}
                    onClick={onRefresh}>Refresh {label.toLowerCase()}</Button></div>
            {loading && <Spinner label={`Loading ${label.toLowerCase()}`} />}
            {children}
        </section>
        {footer}
        {errorId && <p id={errorId} role="alert">{m.dialog === name ? error : ""}</p>}
    </Modal>;
}

function CollectionStatus({ collection, loading, disabled, onMore }) {
    if (loading) return <Spinner size="tiny" label="Loading items" />;
    if (!collection?.loaded) return <p role="status">Not loaded. Refresh or reopen this collection to retry.</p>;
    return <>
        {!collection.items.length && <p role="status">{collection.complete
            ? "No selectable items in this collection." : "No selectable items on loaded pages. Collection is incomplete."}</p>}
        {collection.notice && <p role="status">{collection.notice}</p>}
        {collection.more && <Button disabled={disabled} onClick={() => onMore(collection.more)}>Load more</Button>}
    </>;
}

// Source adapters supply collections and callbacks; this control knows no API,
// configuration path, item identity format or persistence policy.
export function ItemBrowser({ id, label, layout = "tree", selectionMode = "multiselect", collection, childrenOf,
    selected = [], expanded = [], loadingHandle, disabled, onExpand, onSelect, onMore, icon = "folder" }) {
    if (!collection) return <div id={id} role={layout === "list" ? "group" : undefined} aria-label={label} data-metadata-browser />;
    const checked = new Set(selected);
    const open = new Set(expanded);
    const index = new Map();
    const itemIcon = (item, isOpen) => <Icon name={item.expandable ? isOpen ? "folder-open" : "folder" : icon} />;
    function rows(group) {
        return group?.items.map(item => {
            index.set(item.handle, item);
            const children = childrenOf?.(item);
            return <TreeItem key={item.handle} value={item.handle} itemType={item.expandable ? "branch" : "leaf"}
                aria-label={item.name} aria-disabled={disabled || Boolean(item.reason && !item.expandable)}>
                <TreeItemLayout iconBefore={itemIcon(item, open.has(item.handle))}
                    selector={{ "aria-label": `${selectionMode === "single" ? "Select" : "Add"} ${item.name}`, disabled: Boolean(item.reason) || disabled }}
                    aside={item.reason || item.childNotice ? <span className="muted">{item.reason || item.childNotice}</span> : undefined}>{item.name}</TreeItemLayout>
                {item.expandable && open.has(item.handle) && <Tree>
                    {rows(children)}
                    {(!children?.loaded || !children.items.length || children.more || children.notice) &&
                        <TreeItem itemType="leaf" value={`status-${item.handle}`}><TreeItemLayout selector={null}>
                            <CollectionStatus collection={children} loading={loadingHandle != null && loadingHandle === item.handle} disabled={disabled} onMore={onMore} />
                        </TreeItemLayout></TreeItem>}
                </Tree>}
            </TreeItem>;
        });
    }
    if (layout === "list") {
        const items = collection.items.map(item => <div className="picker-list-item" key={item.handle}>
            {itemIcon(item, false)}
            {selectionMode === "single"
                ? <Radio value={item.handle} label={item.name} disabled={disabled || Boolean(item.reason)} />
                : <Checkbox label={item.name} checked={checked.has(item.handle)} disabled={disabled || Boolean(item.reason)} onChange={() => onSelect(item)} />}
            {(item.reason || item.childNotice) && <span className="muted">{item.reason || item.childNotice}</span>}
        </div>);
        return <div id={id} role="group" aria-label={label} data-metadata-browser>
            {selectionMode === "single" ? <RadioGroup value={selected[0] ?? ""} onChange={(_, data) => {
                const item = collection.items.find(entry => entry.handle === data.value);
                if (item) onSelect(item);
            }}>{items}</RadioGroup> : items}
            <CollectionStatus collection={collection} loading={loadingHandle != null && loadingHandle === collection.handle} disabled={disabled} onMore={onMore} />
        </div>;
    }
    return <div id={id} data-metadata-browser>
        <Tree aria-label={label} selectionMode={selectionMode} openItems={expanded} checkedItems={selected}
            onOpenChange={(_, data) => onExpand(data.value, data.open)}
            onCheckedChange={(_, data) => { const item = index.get(data.value); if (item) onSelect(item); }}>
            {rows(collection)}
        </Tree>
        <CollectionStatus collection={collection} loading={loadingHandle != null && loadingHandle === collection.handle} disabled={disabled} onMore={onMore} />
    </div>;
}
