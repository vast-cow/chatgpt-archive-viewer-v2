import { escapeHtml as h } from "../templates/html.ts";

export const svgTags = new Set([
  "svg", "g", "defs", "symbol", "use", "image", "title", "desc", "text", "tspan", "textPath", "path", "rect", "circle",
  "ellipse", "polygon", "polyline", "line", "linearGradient", "radialGradient", "stop", "clipPath", "mask",
  "marker", "pattern", "filter", "feGaussianBlur", "feOffset", "feFlood", "feComposite", "feMerge", "feMergeNode",
  "feColorMatrix", "feBlend", "feDropShadow",
]);

const attributeNames = new Set((
  "viewBox preserveAspectRatio width height x y x1 y1 x2 y2 cx cy r rx ry dx dy d points pathLength " +
  "textLength lengthAdjust transform opacity fill fill-opacity fill-rule stroke stroke-width stroke-opacity " +
  "stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset vector-effect " +
  "clip-rule clip-path clipPathUnits mask maskUnits maskContentUnits marker-start marker-mid marker-end " +
  "markerWidth markerHeight markerUnits refX refY orient id href xlink:href " +
  "font-family font-size font-weight font-style text-anchor dominant-baseline alignment-baseline " +
  "letter-spacing baseline-shift paint-order direction startOffset " +
  "gradientUnits gradientTransform spreadMethod fx fy fr offset stop-color stop-opacity " +
  "patternUnits patternContentUnits patternTransform filter filterUnits primitiveUnits stdDeviation " +
  "in in2 result mode operator k1 k2 k3 k4 type values flood-color flood-opacity color display"
).split(" "));
const cssNames = new Set([...attributeNames].filter((key) =>
  /^(?:fill|stroke|font-|opacity|clip-path|text-anchor|stop-|flood-|color|display)/.test(key)));

function normalize(key: string) {
  return attributeNames.has(key) ? key : key.replace(/[A-Z]/g, (char) => "-" + char.toLowerCase());
}

function svgValue(key: string, value: unknown, scope: string, inWidget: boolean) {
  if (typeof value !== "string" && typeof value !== "number") return;
  const text = String(value);
  if (key === "id") return /^[\w.-]+$/.test(text) ? `${scope}-${text}` : undefined;
  if (key === "href" || key === "xlink:href") return /^#[\w.-]+$/.test(text) ? `#${scope}-${text.slice(1)}` : inWidget ? text : undefined;
  const local = /^url\(\s*#([\w.-]+)\s*\)$/.exec(text);
  if (local) return `url(#${scope}-${local[1]})`;
  if (!inWidget && /[;<>\\]|url\s*\(/i.test(text)) return;
  return text;
}

export function svgAttributes(input: Record<string, unknown>, scope: string, inWidget = false) {
  const attributes: string[] = [];
  const styles: string[] = [];
  for (const [rawKey, value] of Object.entries(input)) {
    if (rawKey === "style") {
      const candidates = typeof value === "string"
        ? value.split(";").map((declaration) => declaration.split(":", 2))
        : value && typeof value === "object" ? Object.entries(value) : [];
      for (const [name, property] of candidates) {
        const key = normalize(name.trim());
        const text = cssNames.has(key) ? svgValue(key, typeof property === "string" ? property.trim() : property, scope, inWidget) : undefined;
        if (text !== undefined) styles.push(`${key}:${text}`);
      }
      continue;
    }
    const key = normalize(rawKey);
    if (!attributeNames.has(key)) continue;
    const text = svgValue(key, value, scope, inWidget);
    if (text !== undefined) attributes.push(`${key === "xlink:href" ? "href" : key}="${h(text)}"`);
  }
  if (styles.length) attributes.push(`style="${h(styles.join(";"))}"`);
  return attributes.length ? " " + attributes.join(" ") : "";
}
