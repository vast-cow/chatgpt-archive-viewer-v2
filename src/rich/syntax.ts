import type { Literal, Parent, Root, RootContent } from "mdast";
import type { Extension } from "mdast-util-from-markdown";
import type { Code, Construct, State } from "micromark-util-types";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { blogSyntax, normalizeTree } from "../markdown/syntax.ts";
import { layoutBlock, layoutTags } from "./layout.ts";
import { bindingTags } from "./widget-tags.ts";
import { columns, containerClose, dedent, nestingLimit, rawClose } from "./boundaries.ts";
import { directiveName, expressionEnd, legacyMarker, matchAt, mediaTags, openingTag, rawTags, voidTags } from "./markup.ts";
import type { Attributes } from "./markup.ts";
import { mediaToken } from "./media.ts";

export interface ChatTag extends Parent {
  type: "chatTag";
  name: string;
  attributes: Attributes;
  children: RootContent[];
  source: string;
  raw?: string;
  incomplete?: boolean;
  block: boolean;
  resolved?: Record<string, unknown>;
}

export interface ChatToken extends Literal {
  type: "chatToken";
  name: string;
  payload: string;
  source: string;
  block: boolean;
}

export interface ChatExpression extends Literal {
  type: "chatExpression";
  name: "value" | "body";
  source: string;
  result?: unknown;
  failed?: boolean;
  block: boolean;
}

export interface ChatControl extends Parent {
  type: "chatControl";
  name: "if" | "each";
  value: string;
  source: string;
  children: RootContent[];
  fallback: RootContent[];
  incomplete?: boolean;
  block: boolean;
}

export type ChatNode = ChatTag | ChatToken | ChatExpression | ChatControl;

declare module "mdast" {
  interface PhrasingContentMap {
    chatTag: ChatTag;
    chatToken: ChatToken;
    chatExpression: ChatExpression;
    chatControl: ChatControl;
  }
  interface RootContentMap {
    chatTag: ChatTag;
    chatToken: ChatToken;
    chatExpression: ChatExpression;
    chatControl: ChatControl;
  }
}

declare module "micromark-util-types" {
  interface TokenTypeMap {
    chatSyntax: "chatSyntax";
    chatLineEnding: "chatLineEnding";
    chatData: "chatData";
  }
}

const markdown = unified().use(remarkParse).use(remarkGfm).use(blogSyntax);
const eol = (code: Code) => code === -5 || code === -4 || code === -3;
const blockTag = (name: string) => layoutBlock(name) || bindingTags.has(name) || mediaTags.has(name) ||
  ["CodeBlock", "WritingBlock", "svg", "Chart", "math"].includes(name);
const markerEscape = "\\";
type Frame = { depth: number; svg: boolean; widget: boolean; values: boolean };

function assistantTree(source: string, frame: Frame): Root {
  const lexemes = new Map<number, { end: number; block: boolean; build: (source: string) => RootContent } | undefined>();

  function lex(start: number) {
    const first = source[start];
    const lineStart = Math.max(source.lastIndexOf("\n", start - 1), source.lastIndexOf("\r", start - 1)) + 1;
    const linePrefix = source.slice(lineStart, start);
    const indent = columns(/^[ \t]*/.exec(linePrefix.split(">").at(-1)!)![0]);
    const buildChildren = (value: string, child: Frame) =>
      assistantTree(dedent(value, indent), child).children;
    if (first === "<") {
      const open = openingTag(source, start, frame.svg, frame.widget);
      if (!open) return;
      const closed = open.selfClosing || voidTags.has(open.name);
      const raw = rawTags.has(open.name);
      if (frame.depth >= nestingLimit && !closed) return;
      const bound = closed ? undefined : raw ? rawClose(source, open.end, open.name) :
        containerClose(source, open.end, open.name, indent, frame.svg || open.name === "svg", frame.widget || layoutTags.has(open.name) || bindingTags.has(open.name));
      const end = bound?.end ?? open.end;
      const block = blockTag(open.name) && (open.name !== "math" || open.attributes.display === true || open.attributes.display === "true" ||
        typeof open.attributes.display === "object");
      return { end, block, build: (serialized: string): ChatTag => {
        const body = bound ? serialized.slice(open.end - start, serialized.lastIndexOf("</")) : "";
        return {
          type: "chatTag", name: open.name, attributes: open.attributes, source: serialized,
          block, incomplete: !closed && !bound || undefined, raw: raw && bound ? body : undefined,
          children: raw || !body ? [] : buildChildren(body, {
            depth: frame.depth + 1, svg: frame.svg || open.name === "svg",
            widget: frame.widget || layoutTags.has(open.name) || bindingTags.has(open.name),
            values: frame.values || layoutTags.has(open.name) || bindingTags.has(open.name) || ["svg", "math"].includes(open.name),
          }),
        };
      } };
    }
    if (first === "") {
      legacyMarker.lastIndex = start;
      const match = legacyMarker.exec(source);
      if (!match) return;
      const name = match[1];
      const payload = match[2] ?? "";
      const block = mediaToken(name) || name === "genui" && payload.includes('"map_widget"');
      return { end: legacyMarker.lastIndex, block, build: (raw: string): ChatToken =>
        ({ type: "chatToken", value: raw, name, payload, source: raw, block }) };
    }
    if (first === "\\") {
      if (!source.startsWith(markerEscape, start)) return;
      return { end: start + markerEscape.length, block: false, build: (): RootContent => ({ type: "text", value: "" }) };
    }
    const directive = matchAt(directiveName, source, start + 1);
    if (!directive && !frame.values) return;
    if (directive && [":", "/"].includes(directive[0])) return;
    const openingEnd = expressionEnd(source, start);
    if (openingEnd < 0) return;
    const value = source.slice(start + 1 + (directive?.length ?? 0), openingEnd - 1).trim();
    if (directive === "#each" || directive === "#if") {
      if (frame.depth >= nestingLimit) return;
      const bound = containerClose(source, openingEnd, "/" + directive.slice(1), indent, frame.svg, frame.widget);
      const child = { ...frame, depth: frame.depth + 1, values: true };
      return { end: bound?.end ?? openingEnd, block: true, build: (serialized: string): ChatControl => ({
        type: "chatControl", name: directive === "#each" ? "each" : "if", value, source: serialized, block: true,
        incomplete: !bound || undefined,
        children: bound ? buildChildren(source.slice(openingEnd, bound.elseStart ?? bound.start), child) : [],
        fallback: bound?.elseEnd === undefined ? [] : buildChildren(source.slice(bound.elseEnd, bound.start), child),
      }) };
    }
    const block = directive === "@body";
    return { end: openingEnd, block, build: (raw: string): ChatExpression =>
      ({ type: "chatExpression", name: block ? "body" : "value", block, value, source: raw }) };
  }

  function construct(flow: boolean): Construct {
    return {
      name: "chatSyntax",
      concrete: flow,
      tokenize(effects, ok, nok) {
        const context = this;
        return start;
        function start(code: Code): State | undefined {
          const offset = context.now().offset;
          if (!lexemes.has(offset)) lexemes.set(offset, lex(offset));
          const found = lexemes.get(offset);
          if (!found || flow && !found.block) return nok(code);
          effects.enter("chatSyntax");
          let data = false;
          return inside(code);

          function inside(code: Code): State | undefined {
            if (context.now().offset >= found!.end && code !== -1) {
              if (context.now().offset !== found!.end) return nok(code);
              if (data) effects.exit("chatData");
              effects.exit("chatSyntax");
              return flow ? after(code) : ok(code);
            }
            if (code === null) return nok(code);
            if (eol(code)) {
              if (data) effects.exit("chatData");
              data = false;
              effects.enter("chatLineEnding");
              effects.consume(code);
              effects.exit("chatLineEnding");
              return inside;
            }
            if (!data) effects.enter("chatData");
            data = true;
            effects.consume(code);
            return inside;
          }

          function after(code: Code): State | undefined {
            if (code === null || eol(code)) return ok(code);
            if (code !== 32 && code !== -2 && code !== -1) return nok(code);
            effects.enter("lineSuffix");
            effects.consume(code);
            effects.exit("lineSuffix");
            return after;
          }
        }
      },
    };
  }

  const flow = construct(true);
  const text = construct(false);
  const extension: Extension = {
    enter: {
      chatSyntax(token) {
        this.enter(lexemes.get(token.start.offset)!.build(this.sliceSerialize(token)), token);
      },
    },
    exit: { chatSyntax(token) { this.exit(token); } },
  };
  const parser = markdown().use(function () {
    const data = this.data();
    (data.micromarkExtensions ??= []).push({
      // HTML flow would consume subsequent Markdown after an unknown opening
      // tag. Inline HTML stays available as escaped literal text.
      disable: { null: ["htmlFlow"] },
      flow: { 60: flow, 123: flow, 0xe200: flow },
      text: { 60: text, 92: text, 123: text, 0xe200: text },
    });
    (data.fromMarkdownExtensions ??= []).push(extension);
  });
  const tree = parser.parse(source);
  normalizeTree(tree);
  return tree;
}

export function parseAssistant(source: string) {
  return assistantTree(source, { depth: 0, svg: false, widget: false, values: false });
}
