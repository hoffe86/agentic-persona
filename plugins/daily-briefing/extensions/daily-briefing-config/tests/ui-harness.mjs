// Real DOM + the shipped production bundle. Only host/network/layout APIs are
// synthetic. No component internals or controller methods are exposed.
import * as fs from "node:fs/promises";
import { JSDOM, VirtualConsole } from "jsdom";
import { afterEach } from "node:test";
import nodeAssert from "node:assert/strict";
export const domAssert = {
    ...nodeAssert,
    equal(actual, expected, message) {
        if (actual?.nodeType || expected?.nodeType) {
            const label = node => node?.nodeType ? `<${node.nodeName.toLowerCase()} id="${node.id ?? ""}">` : String(node);
            nodeAssert.ok(Object.is(actual, expected), message ?? `Expected identical nodes: ${label(actual)} and ${label(expected)}`);
        } else if (message === undefined) nodeAssert.equal(actual, expected);
        else nodeAssert.equal(actual, expected, message);
    },
};
const windows = new Set();
afterEach(() => { for (const window of windows) window.close(); windows.clear(); });

export async function canvasUi(fetch, { resizeObserver = true, setup = () => {} } = {}) {
    const errors = [];
    const console = new VirtualConsole();
    console.on("jsdomError", error => errors.push(error));
    const dom = new JSDOM(await fs.readFile(new URL("../index.html", import.meta.url), "utf8"), {
        url: "http://localhost/#synthetic", runScripts: "outside-only", pretendToBeVisual: true, virtualConsole: console,
    });
    const { window } = dom, { document } = window;
    windows.add(window);
    window.matchMedia = query => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} });
    const observers = new Set();
    window.ResizeObserver = class {
        constructor(callback) { this.callback = callback; this.nodes = new Set(); observers.add(this); }
        observe(node) { this.nodes.add(node); }
        unobserve(node) { this.nodes.delete(node); }
        disconnect() { this.nodes.clear(); }
    };
    window.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
    window.HTMLElement.prototype.scrollIntoView = function () {};
    function layoutHidden(node) {
        for (let element = node; element; element = element.parentElement) {
            if (element.hidden || element.dataset.open === "false" || window.getComputedStyle(element).display === "none") return true;
        }
        return false;
    }
    Object.defineProperty(window.HTMLElement.prototype, "offsetParent", { get() { return layoutHidden(this) ? null : this.parentElement; } });
    Object.defineProperty(window.HTMLElement.prototype, "offsetWidth", { get() { return this.classList.contains("tabs") ? this._width ?? 10000 : 150; } });
    Object.defineProperty(window.HTMLElement.prototype, "offsetHeight", { get() { return layoutHidden(this) ? 0 : 32; } });
    Object.defineProperty(window.HTMLElement.prototype, "clientWidth", {
        get() { return this._width ?? 10000; }, set(value) { this._width = value; },
    });
    Object.defineProperty(window.HTMLElement.prototype, "clientHeight", { get() { return 768; } });
    window.HTMLElement.prototype.getBoundingClientRect = function () {
        const page = this === document.documentElement || this === document.body;
        const width = page ? 10000 : 150, height = page ? 768 : 32;
        return { width, height, x: 20, y: 20, top: 20, left: 20, bottom: height + 20, right: width + 20 };
    };
    window.HTMLElement.prototype.getClientRects = function () { return layoutHidden(this) ? [] : [this.getBoundingClientRect()]; };
    if (!resizeObserver) delete window.ResizeObserver;
    let active = 0, completed = 0;
    window.fetch = async (...args) => {
        active++;
        try { return await fetch(...args); }
        finally { active--; completed++; }
    };
    // Let React, Fluent focus management and loopback fetches settle. An
    // intentionally unresolved test request must not block Cancel interaction.
    async function settle(waitForSave = false) {
        let unchanged = 0, previous = -1;
        for (let i = 0; i < 80; i++) {
            await new Promise(resolve => setTimeout(resolve, 2));
            // Save can still be rechecking DATA or refreshing the draft after a failed write.
            if (waitForSave && document.querySelector('.canvas[aria-busy="true"]')) continue;
            if (completed === previous) unchanged++; else unchanged = 0;
            previous = completed;
            if ((!active && unchanged >= 3) || unchanged >= 15) break;
        }
        if (errors.length) throw errors.shift();
        if (waitForSave) nodeAssert.equal(document.querySelector(".canvas").getAttribute("aria-busy"), "false", "Save did not finish");
    }
    // Array helpers keep the old tests' collection syntax while every returned
    // object remains an actual DOM node from Fluent's render.
    for (const prototype of [window.NodeList.prototype, window.HTMLCollection.prototype]) {
        for (const name of ["map", "find", "filter", "some", "flatMap", "at", "join"])
            prototype[name] = Array.prototype[name];
    }
    function dispatch(node, type, data = {}) {
        let event;
        if (type === "keydown") {
            const codes = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35, Escape: 27, Enter: 13, " ": 32 };
            event = new window.KeyboardEvent(type, { bubbles: true, cancelable: true,
                keyCode: codes[data.key] ?? 0, code: data.key === " " ? "Space" : data.key, ...data });
        }
        else event = new window.Event(type, { bubbles: true, cancelable: true, ...data });
        node.dispatchEvent(event); return event;
    }
    function input(node) {
        // Programmatic test assignments must simulate a browser edit, rather
        // than bypassing React's native value tracker.
        node._valueTracker?.setValue(`${node.value}\u0000`);
        dispatch(node, node.tagName === "SELECT" ? "change" : "input");
    }
    const nativeClick = window.HTMLElement.prototype.click;
    window.HTMLElement.prototype.click = function () {
        if (!this.disabled) { this.focus(); nativeClick.call(this); }
        return settle(this.id === "confirm-save");
    };
    Object.defineProperty(window.HTMLElement.prototype, "tag", { get() { return this.tagName.toLowerCase(); } });
    Object.defineProperty(window.HTMLElement.prototype, "open", { configurable: true, get() {
        return this.dataset.open === "true" || this.getAttribute("aria-expanded") === "true";
    } });
    Object.defineProperty(window.HTMLElement.prototype, "events", { get() {
        const node = this;
        return {
            click: () => node.click(),
            input: () => { input(node); return settle(); },
            change: () => {
                if (node.type === "checkbox" || node.type === "radio") {
                    if (node.id === "reviewed") node.checked = !node.checked;
                    nativeClick.call(node);
                } else { input(node); dispatch(node, "focusout"); }
                return settle();
            },
            submit: () => { dispatch(node, "submit"); return settle(); },
            cancel: () => { dispatch(node, "keydown", { key: "Escape" }); return settle(); },
            keydown: data => { const event = dispatch(node, "keydown", data); return { ...event, completion: settle() }; },
            blur: () => { dispatch(node, "focusout"); return settle(); },
            mouseleave: () => { dispatch(node, "mouseout"); return settle(); },
        };
    } });
    setup(window);
    window.eval(await fs.readFile(new URL("../assets/app.js", import.meta.url), "utf8"));
    await settle();
    const get = id => {
        const node = document.getElementById(id);
        if (!node) throw new Error(`No rendered element: ${id}`);
        return node;
    };
    get.document = document; get.window = window; get.settle = settle;
    get.tooltips = () => [...document.querySelectorAll('[role="tooltip"]')].filter(node =>
        window.getComputedStyle(node).visibility !== "hidden" && window.getComputedStyle(node).display !== "none");
    get.close = () => window.close();
    get.resize = async width => {
        if (width !== undefined) document.querySelector(".tabs").clientWidth = width;
        for (const observer of observers) observer.callback([...observer.nodes].map(target => ({ target, contentRect: target.getBoundingClientRect() })));
        await new Promise(resolve => setTimeout(resolve, 40)); await settle();
    };
    get.exists = id => Boolean(document.getElementById(id));
    get.visible = id => {
        const node = document.getElementById(id);
        return Boolean(node && !node.closest('[hidden], [inert], [data-open="false"]'));
    };
    get.keydown = (node, key) => {
        const event = dispatch(node, "keydown", { key });
        return { get defaultPrevented() { return event.defaultPrevented; }, completion: settle() };
    };
    return get;
}

export async function approveSave(get) {
    await get("save").click();
    await get("reviewed").click();
    return get("confirm-save").click();
}

export async function toolbarAction(get, id) {
    if (get("options").getAttribute("aria-expanded") !== "true") await get("options").click();
    await get(id).click();
}

export function fieldControl(get, pointer) {
    const field = get("fields").querySelectorAll("[data-pointer]").find(node => node.dataset.pointer === pointer);
    if (!field) throw new Error(`Field not rendered: ${pointer}`);
    return get(field.querySelector("label").htmlFor);
}
