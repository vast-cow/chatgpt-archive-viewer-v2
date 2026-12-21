import { bindingTags } from "./widget-tags.ts";
import { layoutTags } from "./layout.ts";
import { closingTag as closing, expressionEnd, legacyMarker as marker, matchAt, openingTag, rawTags, richCandidate, voidTags } from "./markup.ts";
import type { Attributes } from "./markup.ts";
export { expressionEnd, mediaTags, richCandidate } from "./markup.ts";
export type { Attribute, Attributes } from "./markup.ts";

export type RichNode = { type: "text"; value: string } | RichTag | LegacyToken | RichExpression;
export interface RichExpression {
  type: "expression";
  name: "value" | "body" | "each" | "if" | "else" | "/if" | "/each";
  expression: string;
  failed?: boolean;
  result?: unknown;
  source: string;
  start: number;
}
export interface RichTag {
  type: "tag";
  name: string;
  attributes: Attributes;
  children: RichNode[];
  source: string;
  start: number;
  incomplete?: boolean;
  resolved?: Record<string, unknown>;
}
export interface LegacyToken {
  type: "token";
  name: string;
  payload: string;
  source: string;
  start: number;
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

function fenceEnd(source: string, start: number) {
  const opening = matchAt(/(?:`{3,}|~{3,})/y, source, start);
  if (!opening) return;
  const startOfLine = source.lastIndexOf("\n", start - 1) + 1;
  if (!/^[ \t]*(?:>[ \t]*)*$/.test(source.slice(startOfLine, start))) return;
  const endOfLine = source.indexOf("\n", start + opening.length);
  if (endOfLine < 0) return source.length;
  if (opening[0] === "`" && source.slice(start + opening.length, endOfLine).includes("`")) return;
  const closing = /^[ \t]*(?:>[ \t]*)*(`{3,}|~{3,})[ \t]*\r?$/gm;
  closing.lastIndex = endOfLine + 1;
  for (let candidate = closing.exec(source); candidate; candidate = closing.exec(source)) {
    if (candidate[1][0] === opening[0] && candidate[1].length >= opening.length) return closing.lastIndex;
  }
  return source.length;
}

function mathSpanEnd(source: string, start: number) {
  const opening = source.slice(start, start + 2);
  const closing = opening === "\\(" ? "\\)" : opening === "\\[" ? "\\]" : opening === "$$" ? "$$" : undefined;
  if (!closing) return;
  let end = source.indexOf(closing, start + 2);
  while (end > start && closing[0] === "\\" && source[end - 1] === "\\") {
    end = source.indexOf(closing, end + 2);
  }
  if (end > start + 2 && (opening !== "\\(" || !source.slice(start + 2, end).includes("\n"))) return end + 2;
}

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
    if (stack.length && (source[i] === "\\" || source[i] === "$")) {
      const end = mathSpanEnd(source, i);
      if (end !== undefined) {
        i = end - 1;
        continue;
      }
    }
    if (source[i] === "\\") {
      if (["<", "", "\\", "{"].includes(source[i + 1])) i++;
      continue;
    }
    if ((source[i] === "`" || source[i] === "~") && stack.length) {
      const fence = fenceEnd(source, i);
      if (fence !== undefined || source[i] === "`") {
        i = (fence ?? codeSpanEnd(source, i)) - 1;
        continue;
      }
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
    if (source[i] === "{") {
      const command = /^(?:@body|#each|#if|:else|\/if|\/each)(?=\s|})/.exec(source.slice(i + 1))?.[0];
      if (command || stack.some(({ tag }) => layoutTags.has(tag.name) || bindingTags.has(tag.name) || tag.name === "svg")) {
        const end = expressionEnd(source, i);
        if (end > i) {
          const name = (command?.replace(/^[@#:]/, "") ?? "value") as RichExpression["name"];
          flush(i);
          nodes.push({ type: "expression", name, expression: source.slice(i + 1 + (command?.length ?? 0), end - 1).trim(),
            source: source.slice(i, end), start: i });
          cursor = end;
          i = end - 1;
          continue;
        }
      }
    }
    if (source[i] !== "<") continue;
    if (stack.length) {
      const autolink = matchAt(/<https?:\/\/[^<>\s]+>/iy, source, i);
      if (autolink) {
        i += autolink.length - 1;
        continue;
      }
    }
    closing.lastIndex = i;
    const end = closing.exec(source);
    if (end) {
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
    const open = openingTag(source, i, stack.some(({ tag }) => tag.name === "svg"),
      stack.some(({ tag }) => layoutTags.has(tag.name) || bindingTags.has(tag.name)));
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
    } else if (!open.selfClosing && !voidTags.has(open.name)) {
      stack.push({ tag, parent: nodes, openingEnd: open.end });
      nodes = tag.children;
    }
    i = cursor - 1;
  }
  flush(source.length);
  while (stack.length) unwind();
  return nodes;
}
