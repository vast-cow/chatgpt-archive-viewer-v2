import type { ListDocument } from "../archive/list.ts";
import { archiveUrl } from "../archive/route.ts";
import { pathSegment } from "../archive/types.ts";
import type { CodeExcerpt, Conversation, Message, PullRequest } from "../archive/types.ts";
import { english } from "../client/labels.ts";
import { analyzeMarkdown, parseMarkdown, renderMarkdown, titleText } from "../markdown/markdown.ts";
import { mathInsertions, mathMarker } from "../markdown/math-fragments.ts";
import type { MathInsertion, MathRequest } from "../markdown/math-fragments.ts";
import type { Renderers } from "../markdown/renderers.ts";
import { renderRich } from "../rich/render.ts";
import type { SearchDocument } from "../search/types.ts";
import { escapeHtml as h } from "../templates/html.ts";
import { date, label, publicPath, sourceName } from "../templates/shared.ts";
import type { PublishedAttachment } from "./attachments.ts";

export interface RenderedConversation {
  html: string;
  meta: ListDocument;
  search: SearchDocument;
  requests: MathRequest[];
  insertions: MathInsertion[];
  warnings: string[];
}

export function conversationPageId({ source, id }: Pick<Conversation, "source" | "id">) {
  return `${source}/${pathSegment(id)}`;
}

function preview(value: string) {
  const text = value.replace(/\s+/g, " ").trim();
  const chars = Array.from(text.slice(0, 360));
  return chars.length > 160 ? chars.slice(0, 159).join("") + "…" : text;
}

function references(message: Message, id: string, attachment: (url: string) => { href: string } | undefined) {
  if (!message.references?.length) return "";
  const items = message.references.map(({ label: text, url, attachment: asset }, index) => {
    const href = (asset && attachment(asset)?.href) || url;
    return `<li id="${id}-reference-${index + 1}">${href ? `<a href="${h(href)}" rel="noreferrer">${h(text)}</a>` : h(text)}</li>`;
  }).join("");
  return `<details class="references"><summary>${label("references")}</summary><ol>${items}</ol></details>`;
}

function attachmentItems(items: PublishedAttachment[], base: URL) {
  if (!items.length) return "";
  return `<ul class="message-attachments">${items.map(({ name, file, image }) => {
    if (!file) return `<li>${h(name)} · ${label(name === "Image" ? "imageUnavailable" : "fileUnavailable")}</li>`;
    const url = h(publicPath(base, "/attachments/" + file));
    const img = image ? `<img src="${url}" alt="${h(name)}" loading="lazy" decoding="async">` : "";
    return `<li><a href="${url}" download="${h(name)}">${img}<span>${h(name)}</span></a></li>`;
  }).join("")}</ul>`;
}

export async function renderConversation(
  conversation: Conversation, base: URL, renderers: Renderers, resolved: PublishedAttachment[][],
  pageId = conversationPageId(conversation),
): Promise<RenderedConversation> {
  const url = archiveUrl(base.pathname, { conversation: pageId });
  const permalink = (anchor: string) => archiveUrl(base.pathname, { conversation: pageId, anchor });
  const title = titleText(conversation.title || english.untitled);
  const titleHtml = conversation.title ? title.html : label("untitled");
  const selected = new Set(conversation.selected);
  const warnings: string[] = [];
  const requests: MathRequest[] = [];
  const warn = (message: string) => { warnings.push(message); };
  const deferMath = (request: Omit<MathRequest, "warningIndex">) =>
    mathMarker(requests.push({ ...request, warningIndex: warnings.length }) - 1);
  const byName = new Map<string, PublishedAttachment | null>();
  const byArchivePath = new Map<string, PublishedAttachment>();
  for (const [index, message] of conversation.messages.entries()) {
    for (const [attachmentIndex, item] of resolved[index].entries()) {
      if (!item.file) continue;
      const attachment = message.attachments[attachmentIndex];
      if (attachment.path) byArchivePath.set(attachment.path, item);
      const match = byName.get(item.name);
      if (match === undefined) byName.set(item.name, item);
      else if (match && match.file !== item.file) byName.set(item.name, null);
    }
  }

  const body: string[] = [], headings: string[] = [], code: string[] = [];
  const fragments: string[] = [];
  const firstQuestions: { id: string; text: string; hidden: boolean }[] = [];
  let opening: string | undefined;
  let firstDate: string | undefined;
  let lastDate: string | undefined;

  async function renderCode(excerpt: CodeExcerpt) {
    let html: string;
    try {
      html = await renderers.code(excerpt.text, excerpt.language);
    } catch (error) {
      warn(`${url}: ${error instanceof Error ? error.message : String(error)}`);
      html = `<pre><code>${h(excerpt.text)}</code></pre>`;
    }
    return `<details class="excerpt"><summary>${h(excerpt.label)}</summary>
      <div class="code-block"><button type="button" class="js-only copy-code" data-i18n="copyCode">${english.copyCode}</button>${html}</div></details>`;
  }

  for (const [index, message] of conversation.messages.entries()) {
    const id = "message-" + message.id;
    const inSearch = selected.has(message.id);
    const attachments = resolved[index];
    const localAttachment = (href: string) => {
      if (!/^sandbox:\/(?:\/)?|^(?:sediment|file-service):\/\//i.test(href)) return;
      let name: string;
      try { name = decodeURIComponent(href.split(/[?#]/, 1)[0].split("/").at(-1)!); }
      catch { return; }
      const local = attachments.find((item) => item.name === name && item.file);
      const file = local ?? byArchivePath.get(name) ?? byArchivePath.get(name + ".dat") ?? byName.get(name);
      return file?.file ? { href: publicPath(base, "/attachments/" + file.file), image: Boolean(file.image), name: file.name } : undefined;
    };
    async function markdown(source: string, scope: string) {
      if (!source.trim()) return { html: "", text: source, headings: "", code: "" };
      const parsed = parseMarkdown({ id: scope, filename: permalink(id), body: source }, warn);
      const html = await renderMarkdown(parsed, renderers, warn, deferMath, localAttachment, permalink);
      return { html, text: parsed.search.body, headings: parsed.search.headings, code: parsed.search.code };
    }

    const content = conversation.source === "chatgpt" && message.role === "assistant"
      ? await renderRich(message.markdown, {
        scope: id, references: message.references ?? [], permalink,
        markdown: async (tree, scope, output, inline) => {
          const parsed = analyzeMarkdown({ id: scope, filename: permalink(id), body: message.markdown }, tree, warn, output);
          const html = await renderMarkdown(parsed, renderers, warn, deferMath, localAttachment, permalink, output, inline);
          return { html, text: parsed.search.body, headings: parsed.search.headings, code: parsed.search.code };
        },
        media: message.media ?? [], mediaPage: publicPath(base, "/media.html"), widgetPage: publicPath(base, "/widget.html"),
        attachment: localAttachment,
        math: (source, display) => deferMath({ source, display, location: permalink(id), fallback: `<code>${h(source)}</code>` }),
        code: async (source, language) => `<div class="code-block"><button type="button" class="js-only copy-code" data-i18n="copyCode">${english.copyCode}</button>${
          await renderers.code(source, language).catch(() => `<pre><code>${h(source)}</code></pre>`)
        }</div>`,
      }) : await markdown(message.markdown, id);
    if (inSearch) {
      body.push(content.text);
      headings.push(content.headings);
      code.push(content.code);
    }
    if (message.role === "user") {
      const text = preview(content.text);
      firstQuestions.push({ id: message.id, text, hidden: !inSearch });
      if (inSearch && opening === undefined) opening = text;
    }
    if (inSearch) {
      if (message.date) {
        firstDate ??= message.date;
        lastDate = message.date;
      }
    }
    const excerpts: string[] = [];
    for (const excerpt of message.excerpts ?? []) {
      excerpts.push(await renderCode(excerpt));
      if (inSearch) code.push(excerpt.text);
    }
    const pulls: string[] = [];
    for (const [index, pr] of (message.pulls ?? []).entries()) {
      const description = await markdown(pr.description, `${id}-pr-${index + 1}`);
      if (inSearch) {
        body.push(description.text);
        headings.push(description.headings, pr.title);
        code.push(description.code);
      }
      const diff = pr.diff ? await renderCode(pr.diff) : `<p class="muted">${label("diffUnavailable")}</p>`;
      if (inSearch && pr.diff) code.push(pr.diff.text);
      pulls.push(pullRequest(pr, description.html, diff));
    }
    const messageDate = date(message.date, true);
    const originalSource = h(message.markdown).replace(/\r/g, "&#13;");
    const copy = `<template class="message-source">${originalSource}</template>`;
    const original = "rich" in content && content.rich
      ? `<details class="rich-source"><summary>${label("richSource")}</summary><pre><code>${originalSource}</code></pre></details>` : "";
    fragments.push(`<article class="message message-${message.role}" id="${id}" data-message="${h(message.id)}"
      data-parent="${h(message.parent ?? "")}"${inSearch ? "" : " hidden"}>
      <header class="message-header">
        <span class="message-role">${label(message.role)}</span>
        ${message.model ? `<span class="message-model">${h(message.model)}</span>` : ""}
        ${message.status ? `<span class="turn-status turn-${message.status}">${label(message.status)}</span>` : ""}
        ${messageDate}
        <div class="message-actions"><a href="${h(permalink(id))}" data-i18n="permalink">${english.permalink}</a>
          ${message.markdown ? `<button type="button" class="js-only copy-message" data-i18n="copyMessage">${english.copyMessage}</button>` : ""}</div>
      </header>
      <div class="prose">${content.html}${attachmentItems(attachments, base)}${excerpts.join("")}${pulls.join("")}${references(message, id, localAttachment)}${original}</div>${copy}
    </article>`);
  }
  const options = conversation.alternatives.map((id, index) => {
    const question = firstQuestions.find((entry) => entry.id === id);
    const endpoint = conversation.messages.find((entry) => entry.id === id);
    const text = question?.text || (endpoint ? preview(endpoint.markdown) : "");
    return `<option value="${h(id)}" data-alternate="${index + 1}">${english.alternatePath} ${index + 1}${text ? " · " + h(text) : ""}</option>`;
  }).join("");
  const branches = options ? `<label class="branch-select js-only">${label("branch")}
    <select id="branch-select"><option value="${h(conversation.selected.at(-1) ?? "")}" data-i18n="savedPath">${english.savedPath}</option>${options}</select></label>` : "";
  const toc = `<details class="toc"${firstQuestions.some(({ hidden }) => !hidden) ? "" : " hidden"} id="questions">
    <summary>${label("questions")}</summary><ol>${firstQuestions.map(({ id, text, hidden }) =>
      `<li data-question="${h(id)}"${hidden ? " hidden" : ""}><a href="${h(permalink("message-" + id))}"${text ? "" : ' data-i18n="noOpening"'}>${h(text || english.noOpening)}</a></li>`,
    ).join("")}</ol></details>`;
  const description = opening ?? "";
  const published = conversation.updated ?? conversation.created ?? lastDate ?? firstDate ?? "";
  const meta: ListDocument = {
    id: pageId, source: conversation.source, title: title.text, description,
    published, url, messageCount: conversation.selected.length, untitled: !conversation.title || undefined,
  };
  const search: SearchDocument = { id: meta.id, title: meta.title, description, headings: headings.join("\n"),
    body: body.join("\n"), code: code.join("\n") };
  const html = `<div class="conversation">
    <header class="conversation-header"><div class="conversation-meta">${sourceName(conversation.source)}
      <span>·</span> ${published ? date(published) : label("dateUnavailable")} ${conversation.archived ? label("archived") : ""}
      ${conversation.starred ? label("starred") : ""}</div><h1>${titleHtml}</h1>${branches}${toc}</header>
    <p id="empty-path"${conversation.selected.length ? " hidden" : ""} data-i18n="noMessages">${english.noMessages}</p>
    ${fragments.join("\n")}</div>`;
  return { html, meta, search, requests, insertions: requests.length ? mathInsertions(html) : [], warnings };
}

function pullRequest(pr: PullRequest, description: string, diff: string) {
  function metric(value: number | undefined, name: "filesChanged" | "linesAdded" | "linesRemoved") {
    return typeof value === "number" ? `<div><dt>${label(name)}</dt><dd>${value}</dd></div>` : "";
  }
  return `<section class="pull-request">
    <h3>${pr.title ? h(pr.title) : label("pullRequest")}</h3>
    <dl>${metric(pr.files, "filesChanged")}${metric(pr.added, "linesAdded")}${metric(pr.removed, "linesRemoved")}</dl>
    ${description}${diff}</section>`;
}
