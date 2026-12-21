import { closingTag, directiveName, expressionEnd, legacyQuote, matchAt, openingTag, rawTags, voidTags } from "./markup.ts";

export const nestingLimit = 48;

export function columns(indent: string) {
  let width = 0;
  for (const char of indent) width += char === "\t" ? 4 - width % 4 : 1;
  return width;
}

function stripIndent(line: string, width: number) {
  let end = 0;
  let indent = 0;
  while (indent < width && (line[end] === " " || line[end] === "\t")) {
    indent += line[end++] === "\t" ? 4 - indent % 4 : 1;
  }
  return " ".repeat(Math.max(0, indent - width)) + line.slice(end);
}

export function dedent(body: string, openingIndent: number, directIndent?: number, rawLines: [number, number][] = []) {
  const lines = body.split(/(\r\n|\r|\n)/);
  let common = directIndent ?? Infinity;
  if (directIndent === undefined) {
    for (let i = 2; i < lines.length; i += 2) {
      if (lines[i].trim()) common = Math.min(common, columns(/^[ \t]*/.exec(lines[i])![0]));
    }
  }
  if (common === Infinity) return body.trim() ? body.trimStart() : "";
  // A lone region separated from its opener by a blank line can be an
  // indented example. Retain the Markdown code indentation in that case.
  if (lines.length > 3 && !lines[2].trim() && common >= openingIndent + 4) {
    common = openingIndent;
  }
  let raw = 0;
  for (let i = 2; i < lines.length; i += 2) {
    const line = i / 2;
    while (rawLines[raw] && rawLines[raw][1] < line) raw++;
    const range = rawLines[raw];
    if (!range || line < range[0]) lines[i] = stripIndent(lines[i], common);
  }
  lines[0] = lines[0].trimStart();
  return lines.join("");
}

type Frame = {
  close: string; indent: number; base: number; start: number;
  indentAt?: number; thenIndentAt?: number; elseStart?: number; elseEnd?: number;
};
type Boundary = { start: number; end: number };
export interface ContainerBoundary extends Boundary {
  indentAt?: number;
  elseStart?: number;
  elseEnd?: number;
  fallbackIndentAt?: number;
  raw: Boundary[];
}
const triggers = /[<{`~$\\\r\n]/g;
const newLine = /\r\n|\r|\n/g;
const directiveEnd = /\/(?:if|each)\s*}/y;
const paragraphEnd = /(?:\r?\n|\r(?!\n))[ \t]*(?:\r?\n|\r(?!\n))/g;

function lineEnd(source: string, start: number) {
  newLine.lastIndex = start;
  return newLine.exec(source)?.index ?? source.length;
}

export function rawClose(source: string, start: number, name: string): Boundary | undefined {
  const innerRaw = /<(script|style)(?=[\s/>])/ig;
  const closing = new RegExp(`</${name}[ \\t]*>`, "g");
  closing.lastIndex = start;
  let close = closing.exec(source);
  if (name === "AppBlock") {
    innerRaw.lastIndex = start;
    for (let inner = innerRaw.exec(source); close && inner && inner.index < close.index; inner = innerRaw.exec(source)) {
      const opening = /<[^>]*>/y;
      const value = matchAt(opening, source, inner.index);
      if (!value || value.endsWith("/>")) continue;
      const next = new RegExp(`</${inner[1]}[ \\t]*>`, "ig");
      next.lastIndex = inner.index + value.length;
      if (!next.exec(source)) return;
      innerRaw.lastIndex = next.lastIndex;
      if (next.lastIndex > close.index) {
        closing.lastIndex = next.lastIndex;
        close = closing.exec(source);
      }
    }
  }
  if (close) return { start: close.index, end: closing.lastIndex };
}

function codeEnd(source: string, start: number, atLineStart: boolean, base: number) {
  const run = matchAt(source[start] === "`" ? /`+/y : /~+/y, source, start)!;
  if (run.length >= 3 && atLineStart) {
    const line = lineEnd(source, start);
    if (run[0] === "~" || !source.slice(start + run.length, line).includes("`")) {
      const fence = /(?:\r\n|\r|\n)([ \t]*(?:>[ \t]*)*)(`{3,}|~{3,})[ \t]*(?=\r|\n|$)/g;
      fence.lastIndex = line;
      for (let match = fence.exec(source); match; match = fence.exec(source)) {
        const indent = columns(match[1].split(">").at(-1)!);
        if (match[2][0] === run[0] && match[2].length >= run.length && indent <= base + 3) return fence.lastIndex;
      }
      return source.length;
    }
  }
  if (run[0] === "~") return start + run.length;
  paragraphEnd.lastIndex = start;
  const limit = paragraphEnd.exec(source)?.index ?? source.length;
  const ticks = /`+/g;
  ticks.lastIndex = start + run.length;
  for (let match = ticks.exec(source); match && match.index < limit; match = ticks.exec(source)) {
    if (match[0].length === run.length) return ticks.lastIndex;
  }
  return start + run.length;
}

function mathEnd(source: string, start: number) {
  const opening = source.slice(start, start + 2);
  const closing = opening === "\\(" ? "\\)" : opening === "\\[" ? "\\]" : opening === "$$" ? "$$" : undefined;
  if (!closing) return;
  for (let end = source.indexOf(closing, start + 2); end >= 0; end = source.indexOf(closing, end + 2)) {
    if (opening === "\\(" && /[\r\n]/.test(source.slice(start + 2, end))) return;
    if (closing === "$$" || source[end - 1] !== "\\") {
      const body = source.slice(start + 2, end);
      return body.trim() && !/^\s*https?:\/\//i.test(body) && !(opening === "$$" && body.startsWith("()"))
        ? end + 2 : undefined;
    }
  }
}

const prefix = /[ \t]*(?:>[ \t]*)*/y;
const newlineAt = /\r\n|\r|\n/y;
const quoteOrLink = /<(?:[a-z][a-z\d+.-]{1,31}:[^<>\s]*|[^<>\s@]+@[^<>\s@]+)>|<!--[\s\S]*?-->/iy;

// Find a closing delimiter while the micromark construct is open. This
// lookahead is local to a candidate construct. Its Markdown body is parsed
// separately at the indentation established by the container.
export function containerClose(source: string, start: number, name: string, indent: number, svg: boolean, widget: boolean): ContainerBoundary | undefined {
  const root: Frame = { close: name, indent, base: Infinity, start };
  if (!source.includes(name[0] === "/" ? "{" + name : "</" + name, start)) return;
  const stack = [root];
  const raw: Boundary[] = [];
  const nextTrigger = new RegExp(triggers);
  let blank = false;
  let previousCode = false;
  let lineContent = -1;
  let lineIndent = indent;
  let i = start;
  while (i < source.length) {
    nextTrigger.lastIndex = i;
    const next = nextTrigger.exec(source);
    if (!next) break;
    i = next.index;
    const frame = stack.at(-1)!;
    const char = source[i];
    if (char === "\r" || char === "\n") {
      blank = frame.start !== i && lineContent === i;
      const after = i + matchAt(newlineAt, source, i)!.length;
      const leading = matchAt(prefix, source, after)!;
      lineContent = after + leading.length;
      lineIndent = columns(leading.split(">").at(-1)!);
      const branchBoundary = frame.close === "/if" && frame.elseStart === undefined &&
        source[lineContent] === "{" && matchAt(directiveName, source, lineContent + 1) === ":else";
      const willClose = branchBoundary ||
        source.startsWith(frame.close[0] === "/" ? "{" + frame.close : "</" + frame.close, lineContent);
      const hasBody = lineContent < source.length && !/[\r\n]/.test(source[lineContent]);
      const base = frame.base === Infinity ? frame.indent : frame.base;
      if (hasBody && (blank || previousCode) && lineIndent >= base + 4 &&
          (!willClose || lineIndent > frame.indent + 3)) {
        i = lineEnd(source, lineContent);
        previousCode = true;
        continue;
      }
      if (hasBody && !willClose && lineIndent < frame.base) {
        frame.base = lineIndent;
        frame.indentAt = lineContent;
      }
      if (hasBody) previousCode = false;
      i = lineContent;
    } else if (char === "") {
      i += matchAt(legacyQuote, source, i)?.length ?? 1;
    } else if (char === "`" || char === "~") {
      i = codeEnd(source, i, i === lineContent || i === start, Math.min(frame.base, lineIndent));
    } else if (char === "\\" || char === "$") {
      i = mathEnd(source, i) ?? i + (char === "\\" ? 2 : 1);
    } else if (char === "{") {
      const command = matchAt(directiveName, source, i + 1);
      const end = expressionEnd(source, i);
      if (end < 0) {
        i++;
        continue;
      }
      if (command === "#if" || command === "#each") {
        if (stack.length >= nestingLimit * 2) return;
        stack.push({ close: "/" + command.slice(1), indent: lineIndent, base: Infinity, start: end });
      } else if (command === ":else" && frame.close === "/if" && frame.elseStart === undefined) {
        frame.elseStart = i;
        frame.elseEnd = end;
        frame.thenIndentAt = frame.indentAt;
        frame.indentAt = undefined;
        frame.base = Infinity;
      } else if (command === frame.close && matchAt(directiveEnd, source, i + 1)) {
        stack.pop();
        if (!stack.length) return {
          start: i, end, raw, elseStart: frame.elseStart, elseEnd: frame.elseEnd,
          indentAt: frame.elseStart === undefined ? frame.indentAt : frame.thenIndentAt,
          fallbackIndentAt: frame.elseStart === undefined ? undefined : frame.indentAt,
        };
      }
      i = end;
    } else {
      const literal = matchAt(quoteOrLink, source, i);
      if (literal) {
        i += literal.length;
        continue;
      }
      const close = matchAt(closingTag, source, i);
      if (close) {
        const closingName = close.slice(2, -1).trimEnd();
        const index = stack.findLastIndex(({ close }) => close === closingName);
        if (index === 0) return { start: i, end: i + close.length, indentAt: root.indentAt, raw };
        if (index > 0) stack.length = index;
        i += close.length;
        continue;
      }
      const withinSvg = svg || stack.some(({ close }) => close === "svg");
      const open = openingTag(source, i, withinSvg, widget || stack.some(({ close }) => close === "box" || close === "card"));
      if (!open) {
        i++;
        continue;
      }
      i = open.end;
      if (open.selfClosing || voidTags.has(open.name)) continue;
      if (rawTags.has(open.name)) {
        const body = rawClose(source, i, open.name);
        if (body) {
          raw.push({ start: i, end: body.start });
          i = body.end;
        }
      } else if (stack.length < nestingLimit * 2) {
        stack.push({ close: open.name, indent: lineIndent, base: Infinity, start: i });
      } else return;
    }
  }
}
