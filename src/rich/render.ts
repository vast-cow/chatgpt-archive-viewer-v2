import type { MarkdownFragments } from "../markdown/markdown.ts";
import type { Reference } from "../archive/types.ts";
import { escapeHtml as h } from "../templates/html.ts";
import { label } from "../templates/shared.ts";
import type { Attributes, RichNode, RichTag, LegacyToken } from "./parser.ts";
import { parseRich, richCandidate } from "./parser.ts";
import { literal } from "./values.ts";
import { layoutBlock, layoutElement, layoutIcon, layoutInlineChildren, layoutStyle, layoutTags } from "./layout.ts";
import { webUrl } from "./references.ts";

export interface RenderedRich {
  html: string;
  text: string;
  headings: string;
  code: string;
  rich?: boolean;
}

export interface RichContext {
  markdown: (source: string, scope: string, fragments?: MarkdownFragments) => Promise<RenderedRich>;
  code: (source: string, language: string) => Promise<string>;
  protectedRanges: (source: string) => { start: number; end: number }[];
  references: Reference[];
  permalink: (anchor: string) => string;
  attachment: (source: string) => { href: string; image: boolean; name: string } | undefined;
  scope: string;
}

const empty = { html: "", text: "", headings: "", code: "" };

function display(value: unknown): string {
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

function legacyLabel(node: LegacyToken): string {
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

function citations(node: RichTag | LegacyToken, ctx: RichContext) {
  const file = node.name === "FileCite" || node.name === "filecite";
  const ids = node.type === "tag"
    ? [...attributeList(node.attributes, "ref"), ...attributeList(node.attributes, "refs"),
      ...attributeList(node.attributes, "ref_id")]
    : node.payload.split("").filter(Boolean);
  const start = node.type === "tag" ? attribute(node.attributes, "line_range_start") : "";
  const end = node.type === "tag" ? attribute(node.attributes, "line_range_end") : "";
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

const isBlock = (node: Exclude<RichNode, { type: "text" }>) =>
  node.type === "tag" && (node.name === "CodeBlock" || node.name === "WritingBlock" || layoutBlock(node.name));

export async function renderRich(source: string, ctx: RichContext): Promise<RenderedRich> {
  if (!richCandidate.test(source)) return ctx.markdown(source, ctx.scope);
  const nodes = parseRich(source, ctx.protectedRanges(source));
  if (nodes.every((node) => node.type === "text")) return ctx.markdown(source, ctx.scope);
  let prefix = "archiverichplaceholder";
  while (source.includes(prefix)) prefix += "x";
  let serial = 0;

  async function renderNodes(children: RichNode[], scope: string, inline = false, parent?: string): Promise<RenderedRich> {
    let markdown = "";
    const slots = new Map<string, RenderedRich & { block: boolean }>();
    const extraHeadings: string[] = [];
    const extraCode: string[] = [];
    for (const node of children) {
      if (node.type === "text") {
        markdown += node.value;
        continue;
      }
      const slot = `${prefix}${++serial}end`;
      const rendered = await renderNode(node, `${scope}-rich-${serial}`, parent);
      const block = isBlock(node);
      slots.set(slot, { ...rendered, block });
      const atLineStart = /(?:^|\n)[ \t]*(?:>[ \t]*)*$/.test(markdown);
      const quote = /(?:^|\n)([ \t]*(?:>[ \t]*)+)$/.exec(markdown)?.[1] ?? "";
      markdown += block ? `${atLineStart ? "" : "\n\n"}${slot}\n${quote}\n${quote}` : slot;
      if (rendered.headings) extraHeadings.push(rendered.headings);
      if (rendered.code) extraCode.push(rendered.code);
    }
    const result = await ctx.markdown(markdown, scope, slots);
    const html = result.html;
    return {
      html: inline ? html.replace(/^<p>([\s\S]*)<\/p>$/, (full, inner: string) =>
        inner.includes("</p>") ? full : inner) : html,
      text: result.text,
      headings: [result.headings, ...extraHeadings].filter(Boolean).join("\n"),
      code: [result.code, ...extraCode].filter(Boolean).join("\n"),
    };
  }

  async function renderNode(node: RichTag | LegacyToken, scope: string, parent?: string): Promise<RenderedRich> {
    if (node.type === "token") {
      if (["cite", "filecite"].includes(node.name)) return { ...empty, html: citations(node, ctx) };
      const text = legacyLabel(node);
      const u = ["url", "link_title"].includes(node.name) ? webUrl(node.payload.split("").at(-1)) : undefined;
      return { ...empty, text, html: text ? link(h(text), u, "rich-link") : sourceDetails(node.source, true) };
    }
    const a = node.attributes;
    if (node.incomplete) return { ...empty, html: sourceDetails(node.source, !isBlock(node)) };
    if (node.name === "Cite" || node.name === "FileCite") return { ...empty, html: citations(node, ctx) };
    if (node.name === "CodeBlock") {
      const source = node.children.map((child) => child.type === "text" ? child.value : child.source)
        .join("").replace(/^\r?\n|\r?\n[ \t]*$/g, "");
      return { ...empty, code: source, html: await ctx.code(source, attribute(a, "language")) };
    }
    if (layoutTags.has(node.name)) {
      const name = node.name;
      const attributes = Object.fromEntries(Object.entries(a).map(([key, value]) => [key, literal(value)]));
      const { element, wrap } = layoutElement(name, attributes, parent);
      const style = layoutStyle(name, attributes);
      const attrs = ` class="rich-${name}"${style ? ` style="${h(style)}"` : ""}`;
      if (name === "divider") return { ...empty, html: `<hr${attrs}>` };
      if (name === "spacer") return { ...empty, html: `<div${attrs} aria-hidden="true"></div>` };
      if (name === "icon") return { ...empty, html: `<span${attrs} aria-hidden="true">${layoutIcon(attributes.name)}</span>` };
      const nested = await renderNodes(node.children, scope, layoutInlineChildren(name), name);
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

  return { ...await renderNodes(nodes, ctx.scope), rich: true };
}
