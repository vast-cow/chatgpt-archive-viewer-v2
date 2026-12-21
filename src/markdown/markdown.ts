import type { Element, Root as HtmlRoot } from "hast";
import type { Nodes, Root } from "mdast";
import type { ChatNode } from "../rich/syntax.ts";
import type { Handler } from "mdast-util-to-hast";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkRehype from "remark-rehype";
import rehypeStringify from "rehype-stringify";
import { english } from "../client/labels.ts";
import type { SearchDocument } from "../search/types.ts";
import { escapeHtml } from "../templates/html.ts";
import type { MathRequest } from "./math-fragments.ts";
import type { Renderers } from "./renderers.ts";
import { blogSyntax, normalizeTree } from "./syntax.ts";

const parser = unified().use(remarkParse).use(remarkGfm).use(blogSyntax).freeze();
const titleParser = unified().use(remarkParse).freeze();

export interface MarkdownSource {
  id: string;
  filename: string;
  body: string;
}

export interface RenderedNode {
  html: string;
  text: string;
  headings: string;
  code: string;
}

export type NodeOutput = ReadonlyMap<ChatNode, RenderedNode>;

export function isChatNode(node: Nodes): node is ChatNode {
  return node.type === "chatTag" || node.type === "chatToken" || node.type === "chatExpression" || node.type === "chatControl";
}

export interface ParsedMarkdown {
  source: MarkdownSource;
  tree: Root;
  search: Pick<SearchDocument, "headings" | "body" | "code">;
}

export function* walk(node: Nodes): Generator<Nodes> {
  yield node;
  if ("children" in node && !isChatNode(node)) {
    for (const child of node.children) yield* walk(child);
  }
}

export function titleText(source: string) {
  const spans = Array.from(walk(titleParser.parse(source))).filter((node) => node.type === "inlineCode");
  let cursor = 0;
  let text = "";
  let html = "";
  for (const span of spans) {
    const before = source.slice(cursor, span.position!.start.offset);
    text += before + span.value;
    html += escapeHtml(before) + `<code>${escapeHtml(span.value)}</code>`;
    cursor = span.position!.end.offset!;
  }
  const after = source.slice(cursor);
  return { text: text + after, html: html + escapeHtml(after) };
}

function plainText(node: Nodes, includeMath = false, output?: NodeOutput): string {
  if (isChatNode(node)) return output?.get(node)?.text ?? "";
  if (node.type === "text" || node.type === "inlineCode" || (includeMath && node.type === "blogMath")) return node.value;
  if (node.type === "image" || node.type === "imageReference") return node.alt ?? "";
  if (node.type === "break" || node.type === "blogMath" || node.type === "html") return " ";
  if ("children" in node) return node.children.map((child) => plainText(child, includeMath, output))
    .join("depth" in node || ["paragraph", "tableCell", "emphasis", "strong", "delete", "link", "linkReference"].includes(node.type) ? "" : " ");
  return "";
}

function reportFence(filename: string, node: Extract<Nodes, { type: "code" }>, lines: string[], warn: (message: string) => void) {
  if (!node.position) return;
  const { start, end } = node.position;
  const opening = /^(`{3,}|~{3,})/.exec((lines[start.line - 1] ?? "").slice(start.column - 1))?.[1];
  if (!opening) return;
  const closing = /^\s*(?:>\s*)*(`{3,}|~{3,})[ \t]*$/.exec(lines[end.line - 1] ?? "")?.[1];
  const closed = start.line < end.line && closing?.[0] === opening[0] && closing.length >= opening.length;

  for (let line = start.line + 1; line <= end.line; line++) {
    const candidate = /^\s*(?:>\s*)*(`{3,}|~{3,})[^\S\r\n]*$/.exec(lines[line - 1] ?? "")?.[1];
    if (candidate && (candidate[0] !== opening[0] || candidate.length < opening.length)) {
      warn(`${filename}:${line}: mismatched closing code fence (opened at line ${start.line})`);
    }
  }
  if (!closed) warn(`${filename}:${start.line}: unclosed code fence`);
}

export function parseMarkdown(source: MarkdownSource, warn = console.warn): ParsedMarkdown {
  const tree = parser.parse(source.body);
  normalizeTree(tree);
  return analyzeMarkdown(source, tree, warn);
}

export function analyzeMarkdown(
  source: MarkdownSource, tree: Root, warn: (message: string) => void, output?: NodeOutput,
): ParsedMarkdown {
  const lines = source.body.split(/\r\n?|\n/);
  const headingSearch: string[] = [];
  const code: string[] = [];
  const anchors = new Set<string>();

  for (const node of walk(tree)) {
    if (isChatNode(node)) {
      const rendered = output?.get(node);
      if (rendered?.headings) headingSearch.push(rendered.headings);
      if (rendered?.code) code.push(rendered.code);
    }
    if (node.type === "heading") {
      const label = plainText(node, true, output).trim();
      const searchLabel = plainText(node, false, output).trim();
      if (searchLabel) headingSearch.push(searchLabel);
      const slug = label.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, "")
        .trim().replace(/\s+/g, "-") || "section";
      let id = `${source.id}-heading-${slug}`;
      for (let count = 2; anchors.has(id); count++) id = `${source.id}-heading-${slug}-${count}`;
      anchors.add(id);
      node.data = { ...node.data, hProperties: { id } };
    }
    if (node.type === "code") {
      reportFence(source.filename, node, lines, warn);
      if (node.lang?.toLowerCase() !== "mermaid") code.push(node.value);
    }
  }

  return { source, tree, search: { headings: headingSearch.join("\n"), body: plainText(tree, false, output), code: code.join("\n") } };
}

const archiveLink = /^(?:sandbox:\/|(?:sediment|file-service):\/\/)/i;

function unavailableAssetName(url: string) {
  const name = url.split(/[?#]/, 1)[0].split("/").at(-1) ?? "";
  try { return decodeURIComponent(name); }
  catch { return name; }
}

type LocalAttachment = (url: string) => { href: string; image: boolean; name: string } | undefined;

function availability(key: "fileUnavailable" | "imageUnavailable"): Element {
  return { type: "element", tagName: "span", properties: { dataI18n: key },
    children: [{ type: "text", value: english[key] }] };
}

function plainLinkText(node: Element) {
  return node.children.map((child) => child.type === "text" ? child.value : "").join("");
}

function prepareHtml(tree: HtmlRoot, scope: string, attachment?: LocalAttachment, permalink?: (anchor: string) => string) {
  function process(parent: HtmlRoot | Element) {
    for (let index = 0; index < parent.children.length; index++) {
      const node = parent.children[index];
      if (node.type !== "element") continue;
      const { properties } = node;
      if (node.tagName === "a" && typeof properties.href === "string") {
        const href = properties.href;
        const local = attachment?.(href);
        const footnote = Object.hasOwn(properties, "dataFootnoteRef") || Object.hasOwn(properties, "dataFootnoteBackref");
        if (local) {
          properties.href = local.href;
          properties.download = local.name;
        } else if (href.startsWith("#") && !href.startsWith(`#${scope}-`) && !footnote) {
          properties.href = `#${scope}-heading-${href.slice(1)}`;
        } else if (!safeUrl(href)) {
          delete properties.href;
          if (archiveLink.test(href)) {
            node.tagName = "span";
            const name = unavailableAssetName(href);
            if (name && plainLinkText(node) !== name) node.children.push({ type: "text", value: ` (${name})` });
            node.children.push({ type: "text", value: " · " }, availability("fileUnavailable"));
          }
        }
        if (permalink && typeof properties.href === "string" && properties.href.startsWith("#")) {
          const fragment = properties.href.slice(1);
          let anchor = fragment;
          if (!footnote) {
            try { anchor = decodeURIComponent(fragment); } catch { /* Keep a literal percent escape. */ }
          }
          properties.href = permalink(anchor);
        }
      }
      if (node.tagName === "img") {
        const local = typeof properties.src === "string" ? attachment?.(properties.src) : undefined;
        if (local?.image) {
          properties.src = local.href;
          properties.loading = "lazy";
          properties.decoding = "async";
        } else {
          const alt = typeof properties.alt === "string" ? properties.alt : "";
          const name = typeof properties.src === "string" && archiveLink.test(properties.src)
            ? unavailableAssetName(properties.src) : "";
          const text = name && name !== alt ? [alt, name].filter(Boolean).join(" · ") : alt;
          parent.children[index] = {
            type: "element", tagName: "span", properties: { className: ["unavailable-image"] },
            children: [{ type: "text", value: text ? `${text} · ` : "" }, availability("imageUnavailable")],
          };
        }
      }
      if (properties.id === "footnote-label") properties.id = `${scope}-footnote-label`;
      if (Array.isArray(properties.ariaDescribedBy)) {
        properties.ariaDescribedBy = properties.ariaDescribedBy.map((id) =>
          id === "footnote-label" ? `${scope}-footnote-label` : id);
      } else if (properties.ariaDescribedBy === "footnote-label") {
        properties.ariaDescribedBy = [`${scope}-footnote-label`];
      }
      if (Object.hasOwn(node.properties, "dataFootnoteBackref") && typeof node.properties.ariaLabel === "string") {
        const reference = node.properties.ariaLabel;
        node.properties.ariaLabel = english.footnoteBack.replace("{reference}", reference);
        node.properties["data-i18n-aria"] = "footnoteBack";
        node.properties["data-i18n-reference"] = reference;
      }
      process(node);
      if (node.tagName === "table") {
        parent.children[index] = {
          type: "element", tagName: "div",
          properties: { className: ["table-scroll"], tabIndex: 0 },
          children: [node],
        };
      }
    }
  }
  process(tree);
}

function safeUrl(value: string): boolean {
  const protocol = value.trim().replace(/[\u0000-\u0020]/g, "").match(/^([a-z][a-z\d+.-]*):/i)?.[1];
  return !protocol || ["http", "https", "mailto", "tel"].includes(protocol.toLowerCase());
}

const wrap = (className: string, html: string) => `<div class="${className}">${html}</div>`;

export async function renderMarkdown(
  markdown: ParsedMarkdown, renderers: Renderers, warn: (message: string) => void,
  deferMath: (request: Omit<MathRequest, "warningIndex">) => string, attachment?: LocalAttachment,
  permalink?: (anchor: string) => string, output?: NodeOutput, inline = false,
): Promise<string> {
  const { source: { id, filename }, tree } = markdown;
  const rendered = new Map<Nodes, string>();
  let diagram = 0;

  for (const node of walk(tree)) {
    if (node.type !== "blogMath" && node.type !== "code") continue;
    const line = (node.position?.start.line ?? 1);
    const location = `${filename}:${line}`;
    if (node.type === "blogMath") {
      rendered.set(node, deferMath({
        source: node.value.trim(), display: node.display, location,
        fallback: `<code>${escapeHtml(node.value)}</code>`,
      }));
      continue;
    }
    const source = node.value;
    try {
      let html: string;
      if (node.lang?.toLowerCase() === "mermaid") {
        const svg = await renderers.diagram(source, `${id}-diagram-${++diagram}`);
        html = `<figure class="diagram"><div class="diagram-scroll" tabindex="0">${svg}</div>
<button type="button" class="js-only diagram-zoom" data-i18n="zoomDiagram">Zoom diagram</button>
<details><summary data-i18n="diagramSource">Diagram source</summary><pre><code>${escapeHtml(source)}</code></pre></details></figure>`;
      } else {
        const code = await renderers.code(source, node.lang ?? "");
        html = wrap("code-block", `<button type="button" class="js-only copy-code" data-i18n="copyCode">Copy code</button>${code}`);
      }
      rendered.set(node, html);
    } catch (error) {
      warn(`${location}: ${error instanceof Error ? error.message : String(error)}`);
      rendered.set(node, `<pre><code>${escapeHtml(source)}</code></pre>`);
    }
  }

  const generated: Handler = (_state, node) => ({ type: "raw", value: rendered.get(node as Nodes) ?? "" });
  const rich: Handler = (_state, node) => ({ type: "raw", value: output?.get(node as ChatNode)?.html ?? "" });
  const processor = unified()
    .use(remarkRehype, {
      clobberPrefix: `${id}-`,
      footnoteLabel: english.footnotes,
      footnoteLabelProperties: { className: ["sr-only"], "data-i18n": "footnotes" },
      // Pass the reference number to prepareHtml for the default label and client translation.
      footnoteBackLabel: (index, reference) => String(index + 1) + (reference > 1 ? `-${reference}` : ""),
      handlers: {
        chatTag: rich,
        chatToken: rich,
        chatExpression: rich,
        chatControl: rich,
        code: generated,
        blogMath: generated,
        html: (_state, node) => ({ type: "text", value: node.value }),
        blogCallout: (state, node) => ({
          type: "element", tagName: "aside",
          properties: { className: ["callout", `callout-${node.kind}`] },
          children: [{
            type: "element", tagName: "p",
            properties: { className: ["callout-label"], "data-i18n": node.kind },
            children: [{ type: "text", value: node.kind[0].toUpperCase() + node.kind.slice(1) }],
          }, ...state.all(node)],
        }),
      },
    })
    .use(() => (root: HtmlRoot) => {
      prepareHtml(root, id, attachment, permalink);
      const [paragraph] = root.children;
      if (inline && root.children.length === 1 && paragraph.type === "element" && paragraph.tagName === "p") {
        root.children = paragraph.children;
      }
    })
    .use(rehypeStringify, { allowDangerousHtml: true });
  return processor.stringify(await processor.run(tree));
}
