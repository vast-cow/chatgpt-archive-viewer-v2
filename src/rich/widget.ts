import { define, evaluate } from "./expression.ts";
import type { Attribute } from "./parser.ts";
import type { TemplateNode, TemplateTag } from "./template.ts";
import { eachPattern } from "./template.ts";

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

type Plan = { nodes: TemplateNode[]; definitions: number[] };

function isDynamic(node: TemplateNode, scope: Map<string, unknown>): boolean {
  switch (node.type) {
    case "text":
    case "token":
      return false;
    case "expression":
      if (node.failed) return false;
      try {
        if (node.name === "body") define(node.expression, scope);
        else if (node.name === "value") evaluate(node.expression, scope);
        return false;
      } catch { return true; }
    case "tag": {
      if (node.incomplete) return false;
      if (controlTags.has(node.name) || ["AppBlock", "script"].includes(node.name)) return true;
      for (const [key, value] of Object.entries(node.attributes)) {
        if (typeof value !== "object") continue;
        if (/^on[A-Z]/.test(key)) return true;
        try { evaluate(value.expression, scope); } catch { return true; }
      }
      return node.children.some((child) => isDynamic(child, scope));
    }
    case "if":
    case "each":
      if (node.directive.failed) return false;
      try {
        if (node.type === "if") {
          evaluate(node.directive.expression, scope);
          return [...node.children, ...node.fallback].some((child) => isDynamic(child, new Map(scope)));
        }
        const binding = eachPattern(node.directive.expression);
        const values = binding && evaluate(binding.expression, scope);
        if (!binding || !Array.isArray(values)) return true;
        const next = new Map(scope).set(binding.name, values[0]);
        if (binding.index) next.set(binding.index, 0);
        return values.length > 0 && node.children.some((child) => isDynamic(child, next));
      } catch { return true; }
  }
}

export function planWidgets(nodes: TemplateNode[]) {
  const widgets = new Map<number, Plan>();
  let definitions: Extract<TemplateNode, { type: "expression" }>[] = [];
  const scope = new Map<string, unknown>();
  for (const node of nodes) {
    if (node.type === "expression" && node.name === "body") {
      definitions.push(node);
      isDynamic(node, scope);
    } else if (node.type === "tag") {
      if (!node.incomplete && (definitions.some((item) => isDynamic(item, new Map(scope))) ||
          isDynamic(node, new Map(scope)))) {
        widgets.set(node.start, { nodes: [...definitions, node], definitions: definitions.map((item) => item.start) });
      }
      definitions = [];
    } else if (node.type !== "text" || node.value.trim()) {
      definitions = [];
      scope.clear();
    }
  }
  return widgets;
}

const raw = (tag: TemplateTag) => tag.children.map((child) =>
  child.type === "text" ? child.value : "source" in child ? child.source : "").join("");

export async function widgetProgram(
  nodes: TemplateNode[],
  fragment: (source: string, inline: boolean) => Promise<string | undefined>,
): Promise<WidgetProgram> {
  const fragments: string[] = [];
  async function visit(children: TemplateNode[], parent = ""): Promise<WidgetNode[]> {
    const result: WidgetNode[] = [];
    for (const child of children) {
      switch (child.type) {
        case "text": {
          const value = child.value;
          if (!value) break;
          const html = /[`*_>\\\n]|^#{1,6}\s/.test(value) && value.trim() &&
            !["svg", "option", "textarea", "textPath", "tspan"].includes(parent) ? await fragment(value,
            !["card", "box", "row", "col", "grid", "grid-item", "WritingBlock", "form"].includes(parent)) : undefined;
          result.push(html ? { kind: "text", value, fragment: fragments.push(html) - 1 } : { kind: "text", value });
          break;
        }
        case "token": {
          const html = await fragment(child.source, true);
          if (html) result.push({ kind: "text", value: "", fragment: fragments.push(html) - 1 });
          break;
        }
        case "expression":
          if (child.name === "body" || child.name === "value") {
            result.push({ kind: child.name === "body" ? "statement" : "value", code: child.expression });
          }
          break;
        case "tag":
          if (child.incomplete) break;
          if (["AppBlock", "script", "style"].includes(child.name)) {
            result.push({ kind: "tag", name: child.name, attributes: child.attributes, children: [], raw: raw(child) });
          } else if (["Cite", "FileCite", "CodeBlock"].includes(child.name)) {
            const html = await fragment(child.source, true);
            if (html) result.push({ kind: "text", value: "", fragment: fragments.push(html) - 1 });
          } else {
            result.push({ kind: "tag", name: child.name, attributes: child.attributes, children: await visit(child.children,
              parent === "svg" || child.name === "svg" ? "svg" : child.name) });
          }
          break;
        case "if":
          if (!child.directive.failed) result.push({ kind: "if", code: child.directive.expression,
            children: await visit(child.children, parent), fallback: await visit(child.fallback, parent) });
          break;
        case "each": {
          const binding = eachPattern(child.directive.expression);
          if (binding && !child.directive.failed) {
            result.push({ kind: "each", code: binding.expression, name: binding.name, index: binding.index,
              children: await visit(child.children, parent) });
          }
          break;
        }
      }
    }
    return result;
  }
  return { nodes: await visit(nodes), fragments };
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
