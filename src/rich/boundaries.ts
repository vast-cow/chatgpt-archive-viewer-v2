import { closingTag, directiveName, expressionEnd, matchAt, openingTag, rawTags, voidTags } from "./markup.ts";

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

export function dedent(body: string, openingIndent: number) {
  const lines = body.split(/(\r\n|\r|\n)/);
  let common = Infinity;
  for (let i = 2; i < lines.length; i += 2) {
    if (lines[i].trim()) common = Math.min(common, columns(/^[ \t]*/.exec(lines[i])![0]));
  }
  if (common === Infinity) return body.trim() ? body.trimStart() : "";
  // A lone region separated from its opener by a blank line can be an
  // indented example. Retain the Markdown code indentation in that case.
  if (!lines[0].trim() && lines.length > 3 && !lines[2].trim() && common >= openingIndent + 4) {
    common = openingIndent;
  }
  for (let i = 2; i < lines.length; i += 2) lines[i] = stripIndent(lines[i], common);
  lines[0] = lines[0].trimStart();
  return lines.join("");
}

type Frame = { close: string; indent: number; base: number; start: number; elseStart?: number; elseEnd?: number };
type Boundary = { start: number; end: number; elseStart?: number; elseEnd?: number };
const triggers = /[<{`~$\\\r\n]/g;
const newLine = /\r\n|\r|\n/g;
const directiveEnd = /\/(?:if|each)\s*}/y;
const paragraphEnd = /(?:\r\n|\r|\n)[ \t]*(?:\r\n|\r|\n)/g;

function lineEnd(source: string, start: number) {
  newLine.lastIndex = start;
  return newLine.exec(source)?.index ?? source.length;
}

export function rawClose(source: string, start: number, name: string): Boundary | undefined {
  const pattern = new RegExp(`</${name}[ \\t]*>`, "g");
  pattern.lastIndex = start;
  const close = pattern.exec(source);
  return close && { start: close.index, end: pattern.lastIndex } || undefined;
}

function codeEnd(source: string, start: number, atLineStart: boolean) {
  const run = matchAt(source[start] === "`" ? /`+/y : /~+/y, source, start)!;
  if (run.length >= 3 && atLineStart) {
    const line = lineEnd(source, start);
    if (run[0] === "~" || !source.slice(start + run.length, line).includes("`")) {
      const fence = /(?:\r\n|\r|\n)[ \t]*(?:>[ \t]*)*(`{3,}|~{3,})[ \t]*(?=\r|\n|$)/g;
      fence.lastIndex = line;
      for (let match = fence.exec(source); match; match = fence.exec(source)) {
        if (match[1][0] === run[0] && match[1].length >= run.length) return fence.lastIndex;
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
export function containerClose(source: string, start: number, name: string, indent: number, svg: boolean, widget: boolean): Boundary | undefined {
  const root: Frame = { close: name, indent, base: Infinity, start };
  if (!source.includes(name[0] === "/" ? "{" + name : "</" + name, start)) return;
  const stack = [root];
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
      if (frame.start !== i) blank = lineContent === i;
      const after = i + matchAt(newlineAt, source, i)!.length;
      const leading = matchAt(prefix, source, after)!;
      lineContent = after + leading.length;
      lineIndent = columns(leading.split(">").at(-1)!);
      const willClose = source.startsWith(frame.close[0] === "/" ? "{" + frame.close : "</" + frame.close, lineContent);
      const hasBody = lineContent < source.length && !/[\r\n]/.test(source[lineContent]);
      const base = frame.base === Infinity ? frame.indent : frame.base;
      if (hasBody && (blank || previousCode) && lineIndent >= base + 4 && (!willClose || previousCode)) {
        i = lineEnd(source, lineContent);
        previousCode = true;
        continue;
      }
      if (hasBody && !willClose) frame.base = Math.min(frame.base, lineIndent);
      if (hasBody) previousCode = false;
      i = lineContent;
    } else if (char === "`" || char === "~") {
      i = codeEnd(source, i, i === lineContent || i === start);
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
        stack.push({ close: "/" + command.slice(1), indent: lineIndent, base: Infinity, start: end });
      } else if (command === ":else" && frame.close === "/if" && frame.elseStart === undefined) {
        frame.elseStart = i;
        frame.elseEnd = end;
        frame.base = Infinity;
      } else if (command === frame.close && matchAt(directiveEnd, source, i + 1)) {
        stack.pop();
        if (!stack.length) return { start: i, end, elseStart: frame.elseStart, elseEnd: frame.elseEnd };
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
        if (index === 0) return { start: i, end: i + close.length };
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
      if (rawTags.has(open.name)) i = rawClose(source, i, open.name)?.end ?? i;
      else if (stack.length < nestingLimit * 2) {
        stack.push({ close: open.name, indent: lineIndent, base: Infinity, start: i });
      } else return;
    }
  }
}
