import React, { useRef, useState } from "react";
import { Button, Input, Spinner } from "@fluentui/react-components";
import { Icon, ItemBrowser, Modal } from "./picker-controls.jsx";

export const tenantLabel = tenant => `${tenant.name} - ${tenant.id}`;

export function TenantPicker({ m, id, value, onSelect }) {
    const name = `tenant-${id}`;
    const [query, setQuery] = useState("");
    const [selected, setSelected] = useState("");
    const [tenants, setTenants] = useState(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const request = useRef(0);
    const open = m.dialog === name;
    const current = String(value ?? "").toLowerCase();
    async function load() {
        const ticket = ++request.current;
        setLoading(true); setError(""); setNotice(""); setTenants(null); setSelected("");
        try {
            const result = await m.call("POST", "/api/tenants/list", m.revisions());
            if (ticket !== request.current) return;
            setTenants(result.tenants);
            setNotice(result.skipped ? `${result.skipped} connection(s) returned no tenant metadata.` : "");
            if (result.tenants.some(tenant => tenant.id === current)) setSelected(current);
        } catch (failure) {
            if (ticket === request.current) setError(`${failure.message} No automatic retry was made.`);
        } finally { if (ticket === request.current) setLoading(false); }
    }
    function close() {
        if (loading) m.call("POST", "/api/tenants/cancel", m.revisions()).catch(() => {});
        request.current++;
        setLoading(false);
        m.close();
    }
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    const matches = (tenants ?? []).filter(tenant => terms.every(term => tenantLabel(tenant).toLowerCase().includes(term)));
    return <>
        <Button id={`${name}-choose`} aria-haspopup="dialog" aria-controls={`${name}-dialog`} disabled={m.busy || m.hasPending()}
            onClick={() => {
                setQuery("");
                m.focusId = `${name}-refresh`;
                m.open(name);
                load();
            }}>Choose tenant…</Button>
        <Modal m={m} name={name} title="Choose tenant" close={close} actions={<>
            <Button id={`${name}-cancel`} onClick={close}>Cancel</Button>
            <Button id={`${name}-apply`} appearance="primary" className="primary-action"
                disabled={!selected || selected === current || m.busy || loading} onClick={() => {
                    close();
                    m.focusId = `${name}-choose`;
                    return onSelect(selected);
                }}>Apply to draft</Button>
        </>}>
            <p>Tenants reported by your connected Microsoft 365 / WorkIQ connections. Only organization metadata is read.
                Enter other tenant IDs in the field.</p>
            <section className="picker-section" aria-labelledby={`${name}-heading`}>
                <div className="picker-section-heading"><h3 id={`${name}-heading`}>Tenants</h3>
                    <Button id={`${name}-refresh`} icon={<Icon name="refresh" />} disabled={loading}
                        onClick={load}>Refresh tenants</Button></div>
                <Input id={`${name}-search`} type="search" aria-label="Search tenants" contentBefore={<Icon name="search" />}
                    value={query} disabled={!tenants?.length} onChange={(_, data) => setQuery(data.value)} />
                {loading && <Spinner label="Loading tenants" />}
                {tenants && (matches.length ? <ItemBrowser id={`${name}-results`} label="Tenants" layout="list" selectionMode="single" icon="tenant"
                    collection={{ loaded: true, complete: true, items: matches.map(tenant => ({ handle: tenant.id, name: tenantLabel(tenant) })) }}
                    selected={selected ? [selected] : []} onSelect={item => setSelected(item.handle)} />
                    : <p className="muted" role="status">No matching tenants.</p>)}
                {notice && <p className="muted" role="status">{notice}</p>}
            </section>
            <p id={`${name}-error`} role="alert">{open ? error : ""}</p>
        </Modal>
    </>;
}
