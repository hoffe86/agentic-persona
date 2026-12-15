import React from "react";
import { Combobox, Option } from "@fluentui/react-components";

// Current offset, so it reflects daylight saving time on the day the canvas opens.
function offset(zone) {
    try {
        const name = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" })
            .formatToParts(new Date()).find(part => part.type === "timeZoneName")?.value ?? "";
        const match = /^GMT(?:([+-])(\d{2}):(\d{2}))?$/.exec(name);
        if (!match) return null;
        if (!match[1]) return { long: "UTC+00:00", short: "UTC+0" };
        const minutes = match[3] === "00" ? "" : `:${match[3]}`;
        return { long: `UTC${match[1]}${match[2]}:${match[3]}`, short: `UTC${match[1]}${Number(match[2])}${minutes}` };
    } catch { return null; }
}
const searchText = text => text.toLowerCase().replace(/[/_]+/g, " ").trim();
export const timezones = ["UTC", ...(Intl.supportedValuesOf?.("timeZone") ?? []).filter(zone => zone !== "UTC")].map(zone => {
    const utc = offset(zone);
    return { zone, label: utc ? `${zone} (${utc.long})` : zone,
        search: searchText(utc ? `${zone} ${utc.long} ${utc.short}` : zone) };
});
const known = new Set(timezones.map(entry => entry.zone));
const maxOptions = 100;

// Inline Fluent Combobox: type to filter IANA identifiers by name or UTC offset,
// pick one, or keep a host-specific identifier as free text. Selection only edits the draft.
export function TimezoneCombobox({ common, events, value, disabled, onSelect }) {
    const exact = known.has(value);
    const terms = exact ? [] : searchText(value).split(/\s+/).filter(Boolean);
    const matches = timezones.filter(entry => terms.every(term => entry.search.includes(term)));
    return <Combobox {...common} freeform value={value} disabled={disabled} placeholder="Search city, region, identifier or UTC offset"
        selectedOptions={exact ? [value] : []}
        onChange={event => events.onChange(event, { value: event.target.value })} onBlur={events.onBlur}
        onKeyDown={event => { if (event.currentTarget.getAttribute("aria-expanded") !== "true") events.onKeyDown(event); }}
        onOptionSelect={(_, data) => { if (data.optionValue && data.optionValue !== value) onSelect(data.optionValue); }}>
        {matches.slice(0, maxOptions).map(entry => <Option key={entry.zone} value={entry.zone} text={entry.zone}>{entry.label}</Option>)}
        {!matches.length && <Option key="none" value="" disabled text="">No matching timezones. Keep typing to use this identifier.</Option>}
        {matches.length > maxOptions && <Option key="more" value="" disabled text="">{`${matches.length - maxOptions} more. Keep typing to narrow.`}</Option>}
    </Combobox>;
}
