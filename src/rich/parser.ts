export type Attribute = string | true | { expression: string };
export type Attributes = Record<string, Attribute>;
export type RichNode = { type: "text"; value: string } | RichTag | LegacyToken;
export interface RichTag {
  type: "tag";
  name: string;
  attributes: Attributes;
  children: RichNode[];
  source: string;
  start: number;
  incomplete?: boolean;
}
export interface LegacyToken {
  type: "token";
  name: string;
  payload: string;
  source: string;
  start: number;
}

const inlineTags = new Set(["Cite", "FileCite", "Link", "Entity", "FollowUp"]);
const rawTags = new Set(["CodeBlock"]);
const tags = new Set([...inlineTags, ...rawTags, "WritingBlock"]);
export const richCandidate = /[<]/;

function quotedEnd(source: string, start: number): number {
  const quote = source[start];
  for (let i = start + 1; i < source.length; i++) {
    if (source[i] === "\\") i++;
    else if (source[i] === quote) return i + 1;
    else if (quote === "`" && source.startsWith("${", i)) {
      const end = expressionEnd(source, i + 1);
      if (end < 0) return -1;
      i = end - 1;
    }
  }
  return -1;
}

export function expressionEnd(source: string, start: number): number {
  let depth = 1;
  for (let i = start + 1; i < source.length; i++) {
    const char = source[i];
    if (char === '"' || char === "'" || char === "`") {
      const end = quotedEnd(source, i);
      if (end < 0) return -1;
      i = end - 1;
    } else if (char === "{") depth++;
    else if (char === "}" && --depth === 0) return i + 1;
  }
  return -1;
}

const namePattern = /[a-zA-Z][\w:-]*/y;
const spacePattern = /\s*/y;
function matchAt(pattern: RegExp, source: string, start: number) {
  pattern.lastIndex = start;
  return pattern.exec(source)?.[0];
}

function openingTag(source: string, start: number) {
  const name = matchAt(namePattern, source, start + 1);
  if (!name || !tags.has(name) || !/[\s/>]/.test(source[start + 1 + name.length] ?? "")) return;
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

// Markdown can classify an entire custom container as HTML, hiding its code
// spans from the Markdown AST. Inside that container, recognize the same
// backtick runs before looking at custom syntax.
function codeSpanEnd(source: string, start: number) {
  const run = matchAt(/`+/y, source, start)!;
  const paragraphEnd = /\r?\n[ \t]*\r?\n/g;
  paragraphEnd.lastIndex = start;
  const limit = paragraphEnd.exec(source)?.index ?? source.length;
  for (let cursor = start + run.length; cursor < limit;) {
    const next = source.indexOf("`", cursor);
    if (next < 0 || next >= limit) break;
    const closingRun = matchAt(/`+/y, source, next)!;
    cursor = next + closingRun.length;
    if (run.length === closingRun.length) return cursor;
  }
  return start + run.length;
}

const marker = /([\w]+)(?:([^]*))?/y;
const closing = /<\/([a-zA-Z][\w:-]*)\s*>/y;

export function parseRich(source: string, protectedRanges: { start: number; end: number }[] = []): RichNode[] {
  if (!richCandidate.test(source)) return [{ type: "text", value: source }];
  let nodes: RichNode[] = [];
  const stack: { tag: RichTag; parent: RichNode[]; openingEnd: number }[] = [];
  let cursor = 0;
  let rangeIndex = 0;
  function flush(end: number) {
    if (end > cursor) nodes.push({ type: "text", value: source.slice(cursor, end) });
  }
  function unwind() {
    const frame = stack.pop()!;
    // Keep readable children at their original location if the closing tag is missing.
    frame.tag.incomplete = true;
    frame.tag.source = source.slice(frame.tag.start, frame.openingEnd);
    nodes = frame.parent;
    nodes.push(...frame.tag.children);
    frame.tag.children = [];
  }
  for (let i = 0; i < source.length; i++) {
    while (protectedRanges[rangeIndex]?.end <= i) rangeIndex++;
    const range = protectedRanges[rangeIndex];
    if (range && range.start <= i) {
      i = range.end - 1;
      continue;
    }
    if (source[i] === "\\") {
      if (source[i + 1] === "<" || source[i + 1] === "" || source[i + 1] === "\\") i++;
      continue;
    }
    if (source[i] === "`" && stack.length) {
      i = codeSpanEnd(source, i) - 1;
      continue;
    }
    if (source[i] === "") {
      marker.lastIndex = i;
      const match = marker.exec(source);
      if (!match) continue;
      flush(i);
      nodes.push({ type: "token", name: match[1], payload: match[2] ?? "", source: match[0], start: i });
      cursor = marker.lastIndex;
      i = cursor - 1;
      continue;
    }
    if (source[i] !== "<") continue;
    closing.lastIndex = i;
    const end = closing.exec(source);
    if (end && tags.has(end[1])) {
      const index = stack.findLastIndex(({ tag }) => tag.name === end[1]);
      if (index < 0) continue;
      flush(i);
      while (stack.length - 1 > index) unwind();
      const frame = stack.pop()!;
      frame.tag.source = source.slice(frame.tag.start, closing.lastIndex);
      nodes = frame.parent;
      cursor = closing.lastIndex;
      i = cursor - 1;
      continue;
    }
    const open = openingTag(source, i);
    if (!open || stack.length >= 64) continue;
    flush(i);
    const tag: RichTag = { type: "tag", name: open.name, attributes: open.attributes, children: [],
      source: source.slice(i, open.end), start: i };
    nodes.push(tag);
    cursor = open.end;
    if (!open.selfClosing && rawTags.has(open.name)) {
      const stop = source.indexOf(`</${open.name}>`, cursor);
      if (stop >= 0) {
        tag.children.push({ type: "text", value: source.slice(cursor, stop) });
        cursor = stop + open.name.length + 3;
        tag.source = source.slice(i, cursor);
      } else tag.incomplete = true;
    } else if (!open.selfClosing && !["Cite", "FileCite", "FollowUp"].includes(open.name)) {
      stack.push({ tag, parent: nodes, openingEnd: open.end });
      nodes = tag.children;
    }
    i = cursor - 1;
  }
  flush(source.length);
  while (stack.length) unwind();
  return nodes;
}

export function literal(attribute: Attribute | undefined): unknown {
  if (!attribute || typeof attribute !== "object") return attribute;
  try { return JSON.parse(attribute.expression); }
  catch {
    const quoted = /^'([^'\\]*)'$/.exec(attribute.expression);
    return quoted?.[1];
  }
}
