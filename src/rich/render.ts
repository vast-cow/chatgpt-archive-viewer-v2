import type { Root, RootContent } from "mdast";
import type { NodeOutput, RenderedNode } from "../markdown/markdown.ts";
import { isChatNode, walk } from "../markdown/markdown.ts";
import type { Reference } from "../archive/types.ts";
import { escapeHtml as h } from "../templates/html.ts";
import { english } from "../client/labels.ts";
import { label } from "../templates/shared.ts";
import type { Attributes } from "./markup.ts";
import type { ChatNode, ChatTag, ChatToken } from "./syntax.ts";
import { parseAssistant } from "./syntax.ts";
import { materializeTree, visitChat } from "./evaluate.ts";
import { literal } from "./values.ts";
import { layoutElement, layoutIcon, layoutInlineChildren, layoutStyle, layoutTags } from "./layout.ts";
import type { MediaContext } from "./media.ts";
import { renderMedia } from "./media.ts";
import { record } from "./values.ts";
import { renderChart } from "./chart.ts";
import { svgAttributes, svgTags } from "./svg.ts";
import { attributesOf } from "./template.ts";
import { planWidgets, widgetProgram } from "./widget.ts";
import { bindingTags } from "./widget-tags.ts";
import { webUrl } from "./references.ts";

export interface RenderedRich extends RenderedNode {
  rich?: boolean;
}

export interface RichContext extends Omit<MediaContext, "uniqueToken"> {
  markdown: (tree: Root, scope: string, output: NodeOutput, inline: boolean) => Promise<RenderedRich>;
  code: (source: string, language: string) => Promise<string>;
  math: (source: string, display: boolean) => string;
  references: Reference[];
  permalink: (anchor: string) => string;
  scope: string;
  widgetPage: string;
}

const empty = { html: "", text: "", headings: "", code: "" };

export function display(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

export function attribute(attributes: Attributes, key: string): string {
  return display(literal(attributes[key])).replace(/&(?:amp|quot|apos|lt|gt|#39);/g, (item) =>
    ({ "&amp;": "&", "&quot;": '"', "&apos;": "'", "&lt;": "<", "&gt;": ">", "&#39;": "'" })[item] ?? item);
}

function attributeList(attributes: Attributes, key: string): string[] {
  const value = literal(attributes[key]);
  return (Array.isArray(value) ? value : [value]).flatMap((item) => display(item).split(/[\s,]+/)).filter(Boolean);
}

function json(value: string): unknown {
  try { return JSON.parse(value); } catch { return undefined; }
}

function legacyLabel(node: ChatToken): string {
  const fields = node.payload.split("");
  const values = json(fields[0]);
  if (node.name === "entity" || node.name === "entity_metadata" || node.name === "genui") {
    if (Array.isArray(values)) return display(values[1]);
    if (values && typeof values === "object") {
      const data = values as Record<string, unknown>;
      return display(data.title ?? data.name ?? data.label ?? data.query);
    }
  }
  if (["url", "link_title"].includes(node.name)) return fields[0] || fields[1];
  return "";
}

function sourceDetails(source: string, inline = false): string {
  return inline ? `<span class="rich-unavailable" title="${h(source)}">${label("richUnavailable")}</span>` :
    `<details class="rich-source"><summary>${label("richSource")}</summary><pre><code>${h(source)}</code></pre></details>`;
}

function link(content: string, url?: string, className = "", title = ""): string {
  const attrs = `${className ? ` class="${className}"` : ""}${title ? ` title="${h(title)}"` : ""}`;
  return url ? `<a${attrs} href="${h(url)}" rel="noreferrer">${content}</a>` : `<span${attrs}>${content}</span>`;
}

function citations(node: ChatTag | ChatToken, ctx: RichContext) {
  const file = node.name === "FileCite" || node.name === "filecite";
  const ids = node.type === "chatTag"
    ? [...attributeList(node.attributes, "ref"), ...attributeList(node.attributes, "refs"),
      ...attributeList(node.attributes, "ref_id")]
    : node.payload.split("").filter(Boolean);
  const start = node.type === "chatTag" ? attribute(node.attributes, "line_range_start") : "";
  const end = node.type === "chatTag" ? attribute(node.attributes, "line_range_end") : "";
  const lines = start ? ` · L${start}${end && end !== start ? `–${end}` : ""}` : "";
  const exact = ctx.references.filter((ref) => ref.keys?.includes(node.source));
  const targets = ids.length ? ids : [""];
  const rendered = new Set<number>();
  return targets.map((id) => {
    const keyed = id ? ctx.references.filter((ref) => ref.keys?.includes(id)) : [];
    const matches = keyed.length ? keyed : exact.length === 1 && targets.length === 1 ? exact : [];
    if (!matches.length) return link(file ? label("fileCitation") : label("citation"), undefined, "rich-citation", id + lines);
    return matches.map((ref) => {
      const index = ctx.references.indexOf(ref) + 1;
      if (rendered.has(index)) return "";
      rendered.add(index);
      return link(h(ref.label + lines), ctx.permalink(`${ctx.scope}-reference-${index}`), "rich-citation", id);
    }).join(" ");
  }).join(" ");
}

function visibleText(node: RootContent): string {
  if (node.type === "text" || node.type === "inlineCode" || node.type === "html") return node.value;
  if (node.type === "chatExpression") return display(node.result);
  if ("children" in node) return node.children.map(visibleText).join("");
  return "";
}

function renderSvg(node: ChatTag, scope: string) {
  const text: string[] = [];
  function child(current: RootContent, readable: boolean): string {
    if (current.type !== "chatTag") {
      if ("children" in current) return current.children.map((part) => child(part, readable)).join("");
      const value = visibleText(current);
      if (readable && value.trim()) text.push(value.trim());
      return h(value);
    }
    if (current.incomplete || !svgTags.has(current.name)) return "";
    const { name } = current;
    const attrs = svgAttributes(attributesOf(current), scope);
    const root = current === node ? ' class="rich-svg" xmlns="http://www.w3.org/2000/svg" role="img"' : "";
    return `<${name}${root}${attrs}>${current.children.map((item) =>
      child(item, readable || ["title", "desc", "text", "tspan"].includes(name))).join("")}</${name}>`;
  }
  return { ...empty, html: child(node, false), text: text.join(" ") };
}

export async function renderRich(source: string, ctx: RichContext): Promise<RenderedRich> {
  const parsed = parseAssistant(source);
  const { widgets, consumed } = planWidgets(parsed.children);
  const { children, origins } = materializeTree(parsed.children, widgets, consumed);
  const tokenCounts = new Map<string, number>();
  let rich = false;
  visitChat(parsed.children, (node) => {
    rich = true;
    if (node.type === "chatToken") tokenCounts.set(node.name, 1 + (tokenCounts.get(node.name) ?? 0));
  });
  const media = { ...ctx, uniqueToken: (name: string) => tokenCounts.get(name) === 1 };
  let serial = 0;

  async function renderNodes(children: RootContent[], scope: string, inline = false, parent?: string, allowWidgets = true): Promise<RenderedRich> {
    const tree: Root = { type: "root", children };
    const output = new Map<ChatNode, RenderedNode>();
    for (const node of walk(tree)) {
      if (!isChatNode(node)) continue;
      const key = `${scope}-rich-${++serial}`;
      const rendered = await renderNode(node, key, parent);
      const original = node.type === "chatTag" ? origins.get(node) : undefined;
      const widget = allowWidgets && original ? widgets.get(original) : undefined;
      if (widget) {
        // Fragments can contain deferred math. Its result is inserted into
        // the template before the iframe receives the rendered fragment.
        const { nodes, fragments } = await widgetProgram(widget, async (part) =>
          (await renderNodes([part], key + "-static-" + ++serial, false, undefined, false)).html);
        rendered.html = `<section class="rich-widget" data-widget-page="${h(ctx.widgetPage)}">
  <p class="rich-widget-warning" data-i18n="widgetWarning">${english.widgetWarning}</p>
  <div class="rich-widget-actions"><button type="button" hidden data-widget-reset data-i18n="widgetReset">${english.widgetReset}</button></div>
  <p hidden class="rich-widget-error" role="status"></p>
  <div class="rich-widget-output"></div>
  <div class="rich-widget-fallback">${rendered.html}</div>
  <template class="rich-widget-program">${h(JSON.stringify(nodes))}</template>${
    fragments.map((html) => `<template class="rich-widget-fragment">${html}</template>`).join("")}
</section>`;
      }
      output.set(node, rendered);
    }
    return ctx.markdown(tree, scope, output, inline);
  }

  async function renderNode(node: ChatNode, scope: string, parent?: string): Promise<RenderedRich> {
    if (node.type === "chatControl") return { ...empty, html: sourceDetails(node.source, true) };
    if (node.type === "chatExpression") {
      const text = display(node.result);
      return { ...empty, text, html: node.failed ? sourceDetails(node.source, true) : h(text) };
    }
    const external = renderMedia(node, media);
    if (external) return { ...empty, ...external };
    if (node.type === "chatToken") {
      if (node.name === "quoteEnd") return { ...empty };
      if (["cite", "filecite"].includes(node.name)) return { ...empty, html: citations(node, ctx) };
      if (node.name === "genui") {
        const payload = record(json(node.payload));
        const citation = record(payload.citation ?? payload.citations ?? payload);
        const ref = typeof citation.ref === "string" ? citation.ref : undefined;
        const refs = Array.isArray(citation.refs) ? citation.refs.filter((v) => typeof v === "string") : undefined;
        if (ref || refs?.length) {
          const tag: ChatTag = { type: "chatTag", name: "Cite", block: false, attributes: { ...(ref ? { ref } : {}),
            ...(refs ? { refs: { expression: JSON.stringify(refs) } } : {}) }, children: [], source: node.source };
          return { ...empty, html: citations(tag, ctx) };
        }
        const map = record(payload.map_widget);
        if (Array.isArray(map.points)) {
          const tag: ChatTag = { type: "chatTag", name: "MapWidgetV2", block: true, attributes: {}, resolved: { points: map.points },
            source: node.source, children: [] };
          const recovered = renderMedia(tag, media);
          if (recovered) return { ...empty, ...recovered, text: [recovered.text, display(map.answer)].filter(Boolean).join(" ") };
        }
        const math = record(payload.math_block_widget_always_prefetch_v2).content;
        if (typeof math === "string") return { ...empty, html: ctx.math(math, false) };
        const pronunciation = Object.entries(payload).find(([name]) => name.includes("pronunciation"))?.[1];
        const details = record(pronunciation ?? payload.suggest_automation);
        const summary = [details.content ?? details.source_text ?? details.label, details.pronunciation_hint]
          .filter((part): part is string => typeof part === "string").join(" · ");
        if (summary) return { ...empty, text: summary, html: link(h(summary), undefined, "rich-link") };
      }
      const text = legacyLabel(node);
      const u = ["url", "link_title"].includes(node.name) ? webUrl(node.payload.split("").at(-1)) : undefined;
      return { ...empty, text, html: text ? link(h(text), u, "rich-link") : sourceDetails(node.source, true) };
    }
    const a = node.attributes;
    if (node.incomplete) return { ...empty, html: sourceDetails(node.source, !node.block) };
    if (node.name === "legacyQuote") {
      const content = await renderNodes(node.children, scope, !node.block, node.name, false);
      const element = node.block ? "blockquote" : "span";
      return { ...content, html: `<${element} class="rich-quote">${content.html}</${element}>` };
    }
    if (node.name === "Cite" || node.name === "FileCite") return { ...empty, html: citations(node, ctx) };
    if (node.name === "CodeBlock") {
      const source = (node.raw ?? "").replace(/^\r?\n|\r?\n[ \t]*$/g, "");
      return { ...empty, code: source, html: await ctx.code(source, attribute(a, "language")) };
    }
    if (bindingTags.has(node.name)) {
      if (["script", "style", "link", "img"].includes(node.name)) return { ...empty };
      const attributes = attributesOf(node);
      const children = node.name === "AppBlock" ? empty : await renderNodes(node.children, scope, true, node.name);
      const text = children.text.trim() || display(attributes.title ?? attributes.label ?? attributes.placeholder);
      return { ...children, text, html: text ? `<div class="rich-control-fallback">${children.html || h(text)}</div>` : "" };
    }
    if (node.name === "svg") return renderSvg(node, scope);
    if (node.name === "Chart") {
      const attributes = attributesOf(node);
      const chart = renderChart(attributes.content ?? attributes, { data: english.chartData, chart: english.chart });
      return chart ? { ...empty, ...chart } : { ...empty, html: sourceDetails(node.source) };
    }
    if (node.name === "math") {
      const attributes = attributesOf(node);
      const value = display(attributes.value ?? attributes.tex) || node.raw?.trim();
      return { ...empty, html: value ? ctx.math(value, attributes.display === true) : sourceDetails(node.source, true) };
    }
    if (layoutTags.has(node.name)) {
      const name = node.name;
      const attributes = attributesOf(node);
      const { element, wrap } = layoutElement(name, attributes, parent, node.block);
      const style = layoutStyle(name, attributes);
      const attrs = ` class="rich-${name}"${style ? ` style="${h(style)}"` : ""}`;
      if (name === "divider") return { ...empty, html: `<hr${attrs}>` };
      if (name === "spacer") return { ...empty, html: `<div${attrs} aria-hidden="true"></div>` };
      if (name === "icon") return { ...empty, html: `<span${attrs} aria-hidden="true">${layoutIcon(attributes.name)}</span>` };
      const nested = await renderNodes(node.children, scope, layoutInlineChildren(name) && element !== "div", name);
      const text = nested.text.trim() || display(attributes.value ?? attributes.text ?? attributes.label);
      const content = nested.html || h(text);
      let html = `<${element}${attrs}>${element === "table" ? `<tbody>${content}</tbody>` : content}</${element}>`;
      if (wrap === "row") html = `<tr>${html}</tr>`;
      if (wrap === "row" || wrap === "table") html = `<table><tbody>${html}</tbody></table>`;
      if (element === "table" || wrap === "row" || wrap === "table") {
        html = `<div class="table-scroll" tabindex="0">${html}</div>`;
      }
      if (wrap === "list") html = `<ul>${html}</ul>`;
      return { ...nested, text, html, headings: name === "title" ? [text, nested.headings].filter(Boolean).join("\n") : nested.headings };
    }
    const content = await renderNodes(node.children, scope, node.name !== "WritingBlock");
    if (node.name === "WritingBlock") {
      const title = attribute(a, "subject") || attribute(a, "title");
      return { ...content, headings: [title, content.headings].filter(Boolean).join("\n"),
        html: `<section class="rich-writing">${title ? `<header>${h(title)}</header>` : ""}${content.html}</section>` };
    }
    const title = attribute(a, "title") || attribute(a, "value") || attribute(a, "query");
    const id = attribute(a, "ref");
    const candidates = id ? ctx.references.filter((ref) => ref.keys?.includes(id)) : [];
    const rawUrl = attribute(a, "url");
    const url = ctx.attachment(rawUrl)?.href ?? webUrl(rawUrl) ?? (candidates.length === 1 ? candidates[0].url : undefined);
    const text = content.text || title || (url ? new URL(url, "https://archive.invalid").hostname : "");
    const html = content.html || h(text);
    return { ...content, text, html: html ? link(html, url, node.name === "FollowUp" ? "rich-followup" : "rich-link", id) :
      sourceDetails(node.source, true) };
  }

  return { ...await renderNodes(children, ctx.scope), rich };
}
