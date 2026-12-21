import { bindingTags, scriptTags } from "./widget-tags.ts";
import { svgTags } from "./svg.ts";
import { layoutTags } from "./layout.ts";

export type Attribute = string | true | { expression: string };
export type Attributes = Record<string, Attribute>;
const inlineTags = new Set(["Cite", "FileCite", "Link", "Entity", "FollowUp"]);
export const rawTags = new Set(["CodeBlock", "AppBlock", "script", "style", "math"]);
export const mediaTags = new Set(["AsyncImage", "AsyncImageGroup", "MapWidgetV2"]);
const tags = new Set([...inlineTags, ...rawTags, ...layoutTags, ...mediaTags, ...bindingTags, "WritingBlock", "math", "Chart"]);

function quotedEnd(source: string, start: number, nesting = 0): number {
  const quote = source[start];
  for (let i = start + 1; i < source.length; i++) {
    if (source[i] === "\\") i++;
    else if (source[i] === quote) return i + 1;
    else if (quote === "`" && source.startsWith("${", i)) {
      const end = expressionEnd(source, i + 1, nesting + 1);
      if (end < 0) return -1;
      i = end - 1;
    }
  }
  return -1;
}

function regexpEnd(source: string, start: number) {
  let inClass = false;
  for (let i = start + 1; i < source.length; i++) {
    const char = source[i];
    if (char === "\\") i++;
    else if (char === "[") inClass = true;
    else if (char === "]") inClass = false;
    else if (char === "\n" || char === "\r") return -1;
    else if (char === "/" && !inClass) return i + 1;
  }
  return -1;
}

export function expressionEnd(source: string, start: number, nesting = 0): number {
  if (nesting >= 64) return -1;
  let depth = 1;
  const closingDirective = /^\/(?:if|each)(?=\s|})/.test(source.slice(start + 1, start + 8));
  for (let i = start + 1; i < source.length; i++) {
    const char = source[i];
    if (char === '"' || char === "'" || char === "`") {
      const end = quotedEnd(source, i, nesting);
      if (end < 0) return -1;
      i = end - 1;
    } else if (char === "/" && source[i + 1] === "/") {
      const end = source.indexOf("\n", i + 2);
      if (end < 0) return -1;
      i = end;
    } else if (char === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      if (end < 0) return -1;
      i = end + 1;
    } else if (char === "/" && !(closingDirective && i === start + 1) && /(?:[=(:,;!?&|{\[]|\b(?:return|throw|case|yield))\s*$/.test(source.slice(Math.max(start, i - 60), i))) {
      const end = regexpEnd(source, i);
      if (end > i) i = end - 1;
    } else if (char === "{") depth++;
    else if (char === "}" && --depth === 0) return i + 1;
  }
  return -1;
}

const namePattern = /[a-zA-Z][\w:-]*/y;
const spacePattern = /\s*/y;
export function matchAt(pattern: RegExp, source: string, start: number) {
  pattern.lastIndex = start;
  return pattern.exec(source)?.[0];
}

export function openingTag(source: string, start: number, svg: boolean, widget: boolean) {
  const name = matchAt(namePattern, source, start + 1);
  if (!name || scriptTags.has(name) && !widget || !(tags.has(name) || (svg ? svgTags.has(name) : name === "svg")) || !/[\s/>]/.test(source[start + 1 + name.length] ?? "")) return;
  const attributes: Attributes = Object.create(null);
  let i = start + name.length + 1;
  for (;;) {
    i += matchAt(spacePattern, source, i)!.length;
    if (source.startsWith("/>", i)) return { name, attributes, end: i + 2, selfClosing: true };
    if (source[i] === ">") return { name, attributes, end: i + 1, selfClosing: false };
    const key = matchAt(namePattern, source, i);
    if (!key) return;
    i += key.length;
    i += matchAt(spacePattern, source, i)!.length;
    if (source[i] !== "=") {
      attributes[key] = true;
      continue;
    }
    i++;
    i += matchAt(spacePattern, source, i)!.length;
    if (source[i] === "'" || source[i] === '"') {
      const end = quotedEnd(source, i);
      if (end < 0) return;
      attributes[key] = source.slice(i + 1, end - 1);
      i = end;
    } else if (source[i] === "{") {
      const end = expressionEnd(source, i);
      if (end < 0) return;
      attributes[key] = { expression: source.slice(i + 1, end - 1).trim() };
      i = end;
    } else {
      const value = matchAt(/[^\s<>=/]+/y, source, i);
      if (!value) return;
      attributes[key] = value;
      i += value.length;
    }
  }
}

export const voidTags = new Set(["Cite", "FileCite", "FollowUp", "divider", "spacer", "icon", "Chart", "img", "link", "input"]);
export const closingTag = /<\/([a-zA-Z][\w:-]*)\s*>/y;
export const legacyMarker = /([\w]+)(?:([^]*))?/y;
export const directiveName = /(?:@body|#each|#if|:else|\/if|\/each)(?=\s|})/y;
export const legacyQuote = /([^]+)/y;
