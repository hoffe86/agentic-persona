// Deliberately small DOM for the existing VM tests, not a browser/geometry proof.
// Static IDs come only from the shipped markup. Missing IDs fail immediately.
import * as fs from "node:fs/promises";
import { runInNewContext } from "node:vm";

export async function canvasUi(fetch, { dialogs = true, resizeObserver = true } = {}) {
    let document;
    class Element {
        constructor(tag) {
            this.tag = tag; this.tagName = tag.toUpperCase(); this.children = []; this.events = {};
            this.disabled = false; this.value = ""; this.checked = false; this.readOnly = false;
            this.hidden = false; this.open = false; this.attributes = {};
            this.clientWidth = 10000; this.scrollWidth = 0; this.offsetWidth = 150;
            if (!dialogs) this.showModal = undefined;
        }
        append(...children) {
            for (const child of children) {
                if (child instanceof Element) child.parentElement = this;
                this.children.push(child);
            }
        }
        replaceChildren(...children) {
            for (const child of this.children) if (child instanceof Element) child.parentElement = null;
            this.children = [];
            this.append(...children);
        }
        get textContent() { return this.children.map(child => child instanceof Element ? child.textContent : String(child)).join(""); }
        set textContent(text) { this.replaceChildren(text); }
        setAttribute(name, value) {
            this.attributes[name] = String(value);
            if (name === "class") this.className = value;
            else this[name] = value;
        }
        getAttribute(name) { return this.attributes[name] ?? this[name] ?? null; }
        removeAttribute(name) { delete this.attributes[name]; delete this[name]; }
        addEventListener(name, callback) {
            this.events[name] = (event = {}) => callback({
                target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, ...event,
            });
        }
        click() { if (!this.disabled) { this.focus(); return this.events.click?.(); } }
        focus() {
            if (!this.isConnected || this.disabled) return;
            for (let node = this; node; node = node.parentElement) {
                if (node.hidden || (node.tag === "dialog" && !node.open)) return;
                if (node.tag === "details" && !node.open && !node.querySelector("summary")?.contains(this)) return;
            }
            document.activeElement = this;
        }
        get isConnected() { return this === document.body || Boolean(this.parentElement?.isConnected); }
        showModal() { this.open = true; }
        close() { this.open = false; }
        contains(node) { return this === node || this.children.some(child => child instanceof Element && child.contains(node)); }
        matches(selector) {
            if (selector.includes(",")) return selector.split(",").some(part => this.matches(part.trim()));
            if (selector.startsWith(".")) return (this.className ?? "").split(" ").includes(selector.slice(1));
            const attr = selector.match(/^\[([^=]+)=["']?([^"'\]]+)["']?\]$/);
            if (attr) return this.getAttribute(attr[1]) === attr[2];
            return this.tag === selector;
        }
        querySelectorAll(selector) {
            return this.children.flatMap(child => child instanceof Element
                ? [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)] : []);
        }
        querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
    }
    const body = new Element("body");
    const nodes = new Map();
    const markup = await fs.readFile(new URL("../index.html", import.meta.url), "utf8");
    const stack = [body];
    for (const match of markup.matchAll(/<\/?([a-z][\w-]*)([^>]*)>/gi)) {
        const [raw, tag, attributes] = match;
        if (["html", "head", "body", "meta", "link", "script", "title"].includes(tag)) continue;
        if (raw.startsWith("</")) { stack.pop(); continue; }
        const node = new Element(tag);
        for (const attr of attributes.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) {
            const [, name, value] = attr;
            node.setAttribute(name, value ?? true);
            if (["disabled", "hidden", "checked", "open"].includes(name)) node[name] = true;
        }
        if (node.id) { if (nodes.has(node.id)) throw new Error(`Duplicate markup ID: ${node.id}`); nodes.set(node.id, node); }
        stack.at(-1).append(node);
        if (!["input", "br", "hr"].includes(tag) && !raw.endsWith("/>")) stack.push(node);
    }
    document = {
        body, activeElement: body, events: {},
        getElementById(id) { return nodes.get(id) ?? body.querySelectorAll("[id=" + id + "]")[0] ?? null; },
        createElement: tag => new Element(tag),
        addEventListener(name, callback) { this.events[name] = callback; },
    };
    const window = { events: {}, addEventListener(name, callback) { this.events[name] = callback; } };
    const observers = [];
    let loaded;
    const initial = new Promise(resolve => { loaded = resolve; });
    runInNewContext(await fs.readFile(new URL("../app.js", import.meta.url), "utf8"), {
        location: { hash: "#synthetic", pathname: "/" }, history: { replaceState() {} },
        document, window, fetch: async (...args) => {
            const response = await fetch(...args);
            return { ok: response.ok, json: async () => { const data = await response.json(); loaded(); return data; } };
        },
        ...(resizeObserver ? { ResizeObserver: class {
            constructor(callback) { observers.push(callback); }
            observe() {}
        } } : {}),
    });
    await initial;
    await new Promise(setImmediate);
    const get = id => {
        const node = document.getElementById(id);
        if (!node) throw new Error(`No declared or rendered element: ${id}`);
        return node;
    };
    get.document = document;
    get.window = window;
    get.resize = () => observers.forEach(callback => callback());
    // Bubble keyboard input from its actual target, retaining cancellation state.
    get.keydown = (target, key) => {
        let stopped = false;
        const event = {
            target, key, defaultPrevented: false,
            preventDefault() { event.defaultPrevented = true; },
            stopPropagation() { stopped = true; },
        };
        for (let node = target; node && !stopped; node = node.parentElement) {
            node.events.keydown?.({ ...event, currentTarget: node });
        }
        if (!stopped) document.events.keydown?.({ ...event, currentTarget: document });
        return event;
    };
    return get;
}

export async function approveSave(get) {
    await get("save").click();
    get("reviewed").checked = true;
    get("reviewed").events.change();
    return get("save-form").events.submit();
}

export function fieldControl(get, pointer) {
    const labels = get("fields").querySelectorAll("label");
    const label = labels.find(node => node.textContent === pointer.replace(/^\//, "").replaceAll("/", "."));
    if (!label) throw new Error(`Field not rendered: ${pointer}`);
    return get(label.htmlFor);
}
