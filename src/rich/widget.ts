import { define, evaluate } from "./expression.ts";
import type { RootContent } from "mdast";
import type { Attribute } from "./markup.ts";
import type { ChatExpression, ChatTag } from "./syntax.ts";
import { webUrl } from "./references.ts";
import { eachPattern } from "./template.ts";

import { layoutInlineChildren } from "./layout.ts";
import { svgTags } from "./svg.ts";
import { controlTags } from "./widget-tags.ts";

export type WidgetNode =
  | { kind: "text"; value: string; fragment?: number }
  | { kind: "statement" | "value"; code: string }
  | { kind: "if"; code: string; children: WidgetNode[]; fallback: WidgetNode[] }
  | { kind: "each"; code: string; name: string; index?: string; children: WidgetNode[] }
  | { kind: "tag"; name: string; attributes: Record<string, Attribute>; children: WidgetNode[]; raw?: string };

export interface WidgetProgram {
  nodes: WidgetNode[];
  fragments: string[];
}

export interface WidgetContext {
  language: "en" | "ja";
  theme: string;
}

export type WidgetNotice =
  | { type: "ready" }
  | { type: "size"; value: number }
  | { type: "error"; value: string }
  | { type: "copy" | "review" | "url" | "reference"; value: string };

export type WidgetPlan = { node: ChatTag; definitions: ChatExpression[] };

function isDynamic(node: RootContent, scope: Map<string, unknown>): boolean {
  switch (node.type) {
    case "chatExpression":
      try {
        if (node.name === "body") define(node.value, scope);
        else evaluate(node.value, scope);
        return false;
      } catch { return true; }
    case "chatTag": {
      if (node.incomplete) return false;
      if (controlTags.has(node.name) || ["AppBlock", "script"].includes(node.name)) return true;
      for (const [key, value] of Object.entries(node.attributes)) {
        if (typeof value !== "object") continue;
        if (/^on[A-Z]/.test(key)) return true;
        try { evaluate(value.expression, scope); } catch { return true; }
      }
      return node.children.some((child) => isDynamic(child, scope));
    }
    case "chatControl":
      if (node.incomplete) return false;
      try {
        if (node.name === "if") {
          evaluate(node.value, scope);
          return [...node.children, ...node.fallback].some((child) => isDynamic(child, new Map(scope)));
        }
        const binding = eachPattern(node.value);
        const values = binding && evaluate(binding.expression, scope);
        if (!binding || !Array.isArray(values)) return true;
        const next = new Map(scope).set(binding.name, values[0]);
        if (binding.index) next.set(binding.index, 0);
        return values.length > 0 && node.children.some((child) => isDynamic(child, next));
      } catch { return true; }
    default:
      return "children" in node && node.children.some((child) => isDynamic(child, scope));
  }
}

export function planWidgets(nodes: RootContent[]) {
  const widgets = new Map<ChatTag, WidgetPlan>();
  const consumed = new Set<ChatExpression>();
  function scan(children: RootContent[]) {
    let definitions: ChatExpression[] = [];
    const scope = new Map<string, unknown>();
    for (const node of children) {
      if (node.type === "chatExpression" && node.name === "body") {
        definitions.push(node);
        isDynamic(node, scope);
      } else if (node.type === "chatTag") {
        if (!node.incomplete && (definitions.some((item) => isDynamic(item, new Map(scope))) ||
            isDynamic(node, new Map(scope)))) {
          widgets.set(node, { node, definitions });
          definitions.forEach((definition) => consumed.add(definition));
        }
        definitions = [];
      } else if (node.type === "paragraph" && node.children.every((child) =>
        child.type === "chatTag" || child.type === "chatExpression" && child.name === "body" ||
        child.type === "text" && !child.value.trim())) {
        scan(node.children);
      } else {
        if ("children" in node && node.type !== "chatControl") scan(node.children);
        if (node.type !== "text" || node.value.trim()) {
          definitions = [];
          scope.clear();
        }
      }
    }
  }
  scan(nodes);
  return { widgets, consumed };
}

const markdownElements = {
  paragraph: "p", emphasis: "em", strong: "strong", delete: "del", blockquote: "blockquote",
  listItem: "li", table: "table", tableRow: "tr", tableCell: "td", link: "a",
} as const;

export async function widgetProgram(
  plan: WidgetPlan, fragment: (node: RootContent) => Promise<string>,
): Promise<WidgetProgram> {
  const fragments: string[] = [];
  async function staticNode(node: RootContent): Promise<WidgetNode> {
    return { kind: "text", value: "", fragment: fragments.push(await fragment(node)) - 1 };
  }
  async function visit(children: RootContent[], inline = false): Promise<WidgetNode[]> {
    const result: WidgetNode[] = [];
    for (const node of children) {
      switch (node.type) {
        case "text":
          result.push({ kind: "text", value: node.value });
          break;
        case "chatExpression":
          result.push({ kind: node.name === "body" ? "statement" : "value", code: node.value });
          break;
        case "chatTag":
          if (node.incomplete) break;
          if (["Cite", "FileCite", "CodeBlock"].includes(node.name)) result.push(await staticNode(node));
          else result.push({ kind: "tag", name: node.name, attributes: node.attributes, raw: node.raw,
            children: await visit(node.children, layoutInlineChildren(node.name) || svgTags.has(node.name) ||
              controlTags.has(node.name) && node.name !== "form" || ["Link", "Entity", "math"].includes(node.name)) });
          break;
        case "chatControl": {
          if (node.incomplete) break;
          if (node.name === "if") {
            result.push({ kind: "if", code: node.value, children: await visit(node.children, inline),
              fallback: await visit(node.fallback, inline) });
          } else {
            const binding = eachPattern(node.value);
            if (binding) result.push({ kind: "each", code: binding.expression, name: binding.name, index: binding.index,
              children: await visit(node.children, inline) });
          }
          break;
        }
        default:
          if ("children" in node && (node.type === "paragraph" && inline)) {
            result.push(...await visit(node.children));
          } else if ("children" in node && isDynamic(node, new Map())) {
            const name = node.type === "heading" ? `h${node.depth}` : node.type === "list" ? node.ordered ? "ol" : "ul" :
              markdownElements[node.type as keyof typeof markdownElements];
            if (!name) result.push(...await visit(node.children));
            else {
              const href = node.type === "link" ? webUrl(node.url) : undefined;
              result.push({ kind: "tag", name: `markdown:${name}`, attributes: href ? { href } : {},
                children: await visit(node.children) });
            }
          } else result.push(await staticNode(node));
      }
    }
    return result;
  }
  return { nodes: await visit([...plan.definitions, plan.node]), fragments };
}

export function widgetSource(program: WidgetNode[]) {
  let iteration = 0;
  const bracket = (source: string) => `(${source}\n)`;
  function emit(nodes: WidgetNode[], target: string): string {
    return nodes.map((node): string => {
      switch (node.kind) {
        case "statement": return `${node.code}\n;\n`;
        case "value": return `${target}.text(${bracket(node.code)});\n`;
        case "text": return node.fragment === undefined ? `${target}.text(${JSON.stringify(node.value)});\n` :
          `${target}.fragment(${node.fragment},${JSON.stringify(node.value)});\n`;
        case "tag": {
          const attrs = Object.entries(node.attributes).map(([key, val]) =>
            `[${JSON.stringify(key)}]:${typeof val === "object" ? bracket(val.expression) : JSON.stringify(val)}`);
          return `${target}.tag(${JSON.stringify(node.name)},{${attrs.join(",")}},(${target})=>{\n${emit(node.children, target)}},${JSON.stringify(node.raw)});\n`;
        }
        case "if":
          return `if ${bracket(node.code)} {\n${emit(node.children, target)}} else {\n${emit(node.fallback, target)}}\n`;
        case "each":
          return `for (const [${node.index ?? `__archive_index_${++iteration}`}, ${node.name}] of ${target}.entries(${bracket(node.code)})) {\n${emit(node.children, target)}}\n`;
      }
    }).join("");
  }
  return `"use strict";\n${emit(program, "__archive_view")}`;
}
