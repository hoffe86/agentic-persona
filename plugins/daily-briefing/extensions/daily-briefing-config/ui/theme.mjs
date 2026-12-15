// Only documented canvas tokens are mapped. Fluent supplies missing resources
// when the page runs outside the app or a host has not injected its theme yet.
export function readHostTheme(doc, media, light, dark) {
    const root = doc.defaultView.getComputedStyle(doc.documentElement);
    const body = doc.defaultView.getComputedStyle(doc.body);
    const value = name => body.getPropertyValue(name).trim() || root.getPropertyValue(name).trim();
    const mode = doc.body.getAttribute("data-color-mode") || doc.documentElement.getAttribute("data-color-mode");
    const theme = { ...(mode === "dark" || (mode !== "light" && media.matches) ? dark : light) };
    const map = (host, ...tokens) => {
        const resource = value(host);
        if (resource) for (const token of tokens) theme[token] = resource;
    };
    map("--background-color-default", "colorNeutralBackground1", "colorNeutralBackground2",
        "colorNeutralBackground3", "colorNeutralBackground4", "colorNeutralBackground5",
        "colorNeutralBackground6", "colorNeutralBackgroundInverted");
    map("--text-color-default", "colorNeutralForeground1", "colorNeutralForeground1Hover",
        "colorNeutralForeground1Pressed", "colorNeutralForeground1Selected", "colorNeutralForegroundInverted");
    map("--text-color-muted", "colorNeutralForeground2", "colorNeutralForeground3", "colorNeutralForeground4",
        "colorNeutralForegroundDisabled");
    map("--border-color-default", "colorNeutralStroke1", "colorNeutralStroke2", "colorNeutralStrokeAccessible",
        "colorNeutralStroke1Hover", "colorNeutralStroke1Pressed", "colorNeutralStroke1Selected");
    map("--color-focus-outline", "colorStrokeFocus2");
    map("--true-color-blue", "colorBrandBackground", "colorBrandBackgroundHover", "colorBrandBackgroundPressed",
        "colorBrandBackgroundSelected", "colorBrandForeground1", "colorBrandForeground2", "colorBrandStroke1",
        "colorNeutralForeground2BrandHover", "colorNeutralForeground2BrandPressed", "colorNeutralForeground2BrandSelected",
        "colorCompoundBrandBackground", "colorCompoundBrandBackgroundHover", "colorCompoundBrandBackgroundPressed",
        "colorCompoundBrandForeground1", "colorCompoundBrandForeground1Hover", "colorCompoundBrandForeground1Pressed",
        "colorCompoundBrandStroke", "colorCompoundBrandStrokeHover", "colorCompoundBrandStrokePressed");
    map("--true-color-blue-muted", "colorBrandBackground2", "colorNeutralBackground1Hover",
        "colorNeutralBackground1Pressed", "colorNeutralBackground1Selected");
    map("--color-white", "colorNeutralForegroundOnBrand");
    map("--true-color-red", "colorPaletteRedForeground1", "colorPaletteRedForeground2", "colorStatusDangerForeground1");
    map("--true-color-red-muted", "colorPaletteRedBackground1", "colorStatusDangerBackground1");
    map("--font-sans", "fontFamilyBase");
    map("--font-mono", "fontFamilyMonospace");
    map("--font-weight-semibold", "fontWeightSemibold");
    map("--text-body-medium", "fontSizeBase300");
    map("--leading-body-medium", "lineHeightBase300");
    return theme;
}

export function monacoTheme(theme, doc) {
    const probe = doc.createElement("span");
    probe.hidden = true;
    doc.body.append(probe);
    const color = value => {
        probe.style.color = ""; probe.style.color = value;
        if (!probe.style.color) return undefined;
        const computed = doc.defaultView.getComputedStyle(probe).color;
        const channels = computed.match(/^rgba?\(([\d.]+),?\s+([\d.]+),?\s+([\d.]+)(?:[, /]+\s*([\d.]+))?\)$/);
        if (!channels) return /^#[\da-f]{6}(?:[\da-f]{2})?$/i.test(computed) ? computed : undefined;
        return `#${channels.slice(1, 4).map(n => Math.round(Number(n)).toString(16).padStart(2, "0")).join("")}${
            channels[4] === undefined ? "" : Math.round(Number(channels[4]) * 255).toString(16).padStart(2, "0")}`;
    };
    try {
        const background = color(theme.colorNeutralBackground1);
        const rgb = background?.slice(1, 7).match(/../g)?.map(n => parseInt(n, 16));
        const colors = {
            "editor.background": background, "editor.foreground": color(theme.colorNeutralForeground1),
            "editorLineNumber.foreground": color(theme.colorNeutralForeground3),
            "editorLineNumber.activeForeground": color(theme.colorNeutralForeground1),
            "editorCursor.foreground": color(theme.colorStrokeFocus2),
            "editor.selectionBackground": color(theme.colorBrandBackground2),
            "editor.inactiveSelectionBackground": color(theme.colorNeutralBackground3),
            "editorWidget.background": background, "editorWidget.border": color(theme.colorNeutralStroke1),
            "editorGutter.background": background, "editorOverviewRuler.border": color(theme.colorNeutralStroke1),
        };
        return { base: rgb && rgb[0] * .299 + rgb[1] * .587 + rgb[2] * .114 < 128 ? "vs-dark" : "vs",
            inherit: true, rules: [], colors: Object.fromEntries(Object.entries(colors).filter(([, value]) => value)) };
    } finally { probe.remove(); }
}
