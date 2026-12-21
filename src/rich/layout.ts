export const layoutTags = new Set([
  "box", "card", "row", "col", "grid", "grid-item", "text", "title", "caption", "label",
  "icon", "badge", "divider", "spacer", "list", "list-item", "table", "table-row", "table-cell",
]);

const inline = new Set(["icon", "badge", "label", "text"]);
const textComponents = new Set([...inline, "title", "caption"]);
export const layoutBlock = (name: string) => layoutTags.has(name) && !inline.has(name);
export const layoutInlineChildren = (name: string) => textComponents.has(name);

const lengths: Record<string, string> = {
  none: "0", xs: ".25rem", sm: ".375rem", md: ".5rem", lg: ".75rem", xl: "1rem", "2xl": "1.25rem",
  full: "9999px", pill: "9999px",
};
const sizes: Record<string, string> = {
  "2xs": ".6875rem", xs: ".75rem", sm: ".875rem", md: "1rem", lg: "1.125rem", xl: "1.25rem", "2xl": "1.5rem", "3xl": "1.875rem",
};
const colors: Record<string, string> = {
  default: "var(--ink)", primary: "var(--ink)", secondary: "var(--muted)", tertiary: "var(--muted)",
  subtle: "var(--muted)", accent: "var(--accent)", info: "var(--accent)", success: "var(--rich-success)",
  warning: "var(--rich-warning)", danger: "var(--rich-danger)", error: "var(--rich-danger)",
  surface: "var(--surface)", "surface-primary": "var(--surface)", "surface-secondary": "var(--panel)",
  "surface-tertiary": "var(--selected-background)", "surface-elevated": "var(--panel)",
  border: "var(--line)", "border-default": "var(--line)", "border-subtle": "var(--tinted-line)",
};
const space = (value: unknown, factor = 1): string | undefined => {
  if (typeof value === "number" && Number.isFinite(value)) return `${value * factor}px`;
  if (typeof value !== "string") return;
  const key = value.trim();
  if (Object.hasOwn(lengths, key) && key !== "full" && key !== "pill") return lengths[key];
  if (/^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(key)) return `${Number(key) * factor}px`;
  if (/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:%|px|r?em|v[wh]|ch|fr)$/.test(key) ||
      /^(?:auto|min-content|max-content|fit-content)$/.test(key)) return key;
};

export function color(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  if (Object.hasOwn(colors, value)) return colors[value];
  if (/^(?:#[\da-f]{3,8}|[a-z]+|(?:rgba?|hsla?)\([\d.%+, /-]+\))$/i.test(value)) return value;
}

const alignments: Record<string, string> = {
  start: "flex-start", end: "flex-end", center: "center", stretch: "stretch", baseline: "baseline",
  between: "space-between", around: "space-around", evenly: "space-evenly",
};
const weights: Record<string, string> = {
  light: "300", normal: "400", regular: "400", medium: "500", semibold: "600", bold: "700",
};

function sides(value: unknown, property: "padding" | "gap") {
  if (!value || typeof value !== "object") return [];
  const names: Record<string, string> = property === "padding"
    ? { x: "inline", y: "block", horizontal: "inline", vertical: "block", top: "top", right: "right",
      bottom: "bottom", left: "left", inline: "inline", block: "block" }
    : { x: "column", y: "row", horizontal: "column", vertical: "row", column: "column", row: "row" };
  return Object.entries(value).flatMap(([key, item]) => {
    const name = Object.hasOwn(names, key) ? names[key] : undefined;
    const length = space(item, 4);
    return name && length ? [[property === "gap" ? `${name}-gap` : `padding-${name}`, length]] : [];
  });
}

export function layoutStyle(name: string, a: Record<string, unknown>): string {
  const style: [string, string][] = [];
  const set = (property: string, value: string | undefined) => { if (value) style.push([property, value]); };
  set("gap", space(a.gap, 4));
  set("padding", space(a.padding, 4));
  for (const property of ["gap", "padding"] as const) {
    for (const [key, value] of sides(a[property], property)) set(key, value);
  }
  set("border-radius", typeof a.radius === "string" && Object.hasOwn(lengths, a.radius) ? lengths[a.radius] : space(a.radius));
  if (a.border === true || a.border === "true" || a.border === "") set("border", "1px solid var(--line)");
  else if (a.border && typeof a.border === "object") {
    const border = a.border as Record<string, unknown>;
    const pattern = typeof border.style === "string" && /^(?:solid|dashed|dotted|double)$/.test(border.style) ? border.style : "solid";
    set("border", `${space(border.size ?? border.width) ?? "1px"} ${pattern} ${color(border.color) ?? "var(--line)"}`);
  } else if (a.border !== false && a.border !== "false" && a.border !== "none") {
    const borderColor = color(a.border);
    if (borderColor) set("border", `1px solid ${borderColor}`);
  }
  set("background-color", color(a.background));
  set(name === "divider" ? "border-color" : "color", color(a.color));
  for (const [key, property] of [
    ["width", "width"], ["height", "height"], ["minWidth", "min-width"], ["maxWidth", "max-width"],
    ["minHeight", "min-height"], ["maxHeight", "max-height"],
  ]) set(property, a[key] === "full" ? "100%" : space(a[key]));
  if (typeof a.flex === "number" || typeof a.flex === "string" && /^(?:none|auto|\d+(?:\.\d+)?(?: \d+(?:\.\d+)?(?: (?:auto|0|\d+(?:%|px)))?)?)$/.test(a.flex)) {
    set("flex", String(a.flex));
  } else if (a.flex && typeof a.flex === "object") {
    const flex = a.flex as Record<string, unknown>;
    if (typeof flex.grow === "number") set("flex-grow", String(flex.grow));
    if (typeof flex.shrink === "number") set("flex-shrink", String(flex.shrink));
    set("flex-basis", space(flex.basis));
  }
  if (typeof a.align === "string" && Object.hasOwn(alignments, a.align)) set("align-items", alignments[a.align]);
  if (typeof a.justify === "string" && Object.hasOwn(alignments, a.justify)) set("justify-content", alignments[a.justify]);
  if (typeof a.textAlign === "string" && /^(?:left|right|center|justify|start|end)$/.test(a.textAlign)) set("text-align", a.textAlign);
  if (typeof a.weight === "string" && Object.hasOwn(weights, a.weight)) set("font-weight", weights[a.weight]);
  else if (/^[1-9]00$/.test(String(a.weight))) set("font-weight", String(a.weight));
  if (textComponents.has(name)) set("font-size", typeof a.size === "string" && Object.hasOwn(sizes, a.size) ? sizes[a.size] : space(a.size));
  if (name === "spacer") set("min-height", space(a.size, 4));
  if (a.clip === true || a.clip === "true") set("overflow", "hidden");
  if (a.direction === "row" || a.direction === "horizontal") {
    set("flex-direction", "row");
    set("flex-wrap", "wrap");
  }
  if (a.direction === "col" || a.direction === "column") set("flex-direction", "column");
  if (name === "grid") {
    const columns = Number(a.columns);
    if (Number.isInteger(columns) && columns > 0 && columns <= 24) set("--rich-columns", String(columns));
    else if (Array.isArray(a.columns)) {
      const tracks = a.columns.map((track) => space(track));
      if (tracks.length && tracks.every(Boolean)) set("grid-template-columns", tracks.join(" "));
    }
  }
  if (name === "grid-item") {
    const span = Number(a.span ?? a.colSpan);
    if (Number.isInteger(span) && span > 0 && span <= 24) set("grid-column", `span ${span}`);
  }
  return style.map(([property, value]) => `${property}:${value}`).join(";");
}

const elements: Record<string, string> = {
  card: "section", title: "strong", text: "span", caption: "p", label: "span", badge: "span", icon: "span",
  divider: "hr", list: "ul", "list-item": "li", table: "table", "table-row": "tr", "table-cell": "td",
};
const icons: Record<string, string> = {
  "arrow-down": "↓", "arrow-up": "↑", "arrow-right": "→", "arrow-left": "←", "arrow-left-right": "↔",
  check: "✓", "check-circle": "✓", "check-circle-2": "✓", copy: "▣", "rotate-ccw": "↺",
  info: "ⓘ", warning: "⚠", "circle-alert": "⚠", "external-link": "↗", link: "↗", scale: "⚖",
  search: "⌕", clock: "◷", star: "☆", plus: "+", minus: "−",
};

export function layoutElement(name: string, a: Record<string, unknown>, parent?: string, blockText = false) {
  let element = Object.hasOwn(elements, name) ? elements[name] : "div";
  if (name === "text" && blockText) element = "div";
  if (name === "list" && (a.ordered === true || a.type === "ordered" || a.type === "number")) element = "ol";
  if (name === "table-cell" && (a.header === true || a.type === "header")) element = "th";
  // A single archived row or cell still has a valid HTML representation.
  if (name === "table-row" && parent !== "table") return { element, wrap: "table" };
  if (name === "table-cell" && parent !== "table-row") return { element, wrap: "row" };
  if (name === "list-item" && parent !== "list") return { element, wrap: "list" };
  return { element };
}

export function layoutIcon(name: unknown) {
  return typeof name === "string" && Object.hasOwn(icons, name) ? icons[name] : "•";
}
