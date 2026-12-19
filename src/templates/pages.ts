import { site } from "../../site.config.ts";
import type { ListDocument } from "../search/types.ts";
import type { Source } from "../archive/types.ts";
import { english } from "../client/labels.ts";
import type { Label } from "../client/labels.ts";
import { searchOrderLabels } from "../client/search-results.ts";
import { escapeHtml as h } from "./html.ts";

export const publicPath = (base: URL, path = "/") => base.pathname + path.replace(/^\//, "");
export const label = (key: Label) => `<span data-i18n="${key}">${english[key]}</span>`;

function searchDialog(base: URL) {
  const orders = Object.entries(searchOrderLabels).map(([value, key]) =>
    `<option value="${value}" data-i18n="${key}">${english[key]}</option>`).join("");
  return `<dialog id="search-dialog" class="search-dialog" data-manifest="${h(publicPath(base, "/search/manifest.json"))}" aria-labelledby="search-heading">
  <div class="dialog-header"><h2 id="search-heading" data-i18n="search">Search</h2>
    <form method="dialog"><button type="submit" data-i18n="close">Close</button></form></div>
  <label class="search-label" for="search-query" data-i18n="searchQuery">Search conversations</label>
  <input id="search-query" type="search" autocomplete="off" autofocus>
  <div class="search-options">
    <label><input id="search-code" type="checkbox"> ${label("includeCode")}</label>
    <label>${label("sortOrder")} <select id="search-order">${orders}</select></label>
  </div>
  <div id="search-limited" role="status" data-i18n="searchLimited" hidden>${english.searchLimited}</div>
  <div id="search-unavailable" role="status" data-i18n="searchUnavailable" hidden>${english.searchUnavailable}</div>
  <div id="search-status" role="status" aria-live="polite"></div>
  <button type="button" id="search-retry" data-i18n="retry" hidden>Retry</button>
  <div id="search-page-count" class="page-count" role="status" hidden></div>
  <nav id="search-pagination" data-i18n-aria="searchPagination" aria-label="Search results pages" hidden>
    <button type="button" id="search-previous" data-i18n="searchPrevious" aria-controls="search-results">Previous</button>
    <button type="button" id="search-next" data-i18n="searchNext" aria-controls="search-results">Next</button>
  </nav>
  <ol id="search-results" class="search-results"></ol>
</dialog>`;
}

export function layout(base: URL, title: string, sidebar: string, content: string, hasMath = false) {
  const path = (value: string) => h(publicPath(base, value));
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<title>${h(title)}</title>
<link rel="stylesheet" href="${path("/assets/site.css")}">${hasMath ? `
<link rel="stylesheet" href="${path("/assets/mathjax.css")}">` : ""}
<script type="module" src="${path("/assets/site.js")}"></script>
</head>
<body>
<a class="skip-link" href="#main-content" data-i18n="skip">Skip to content</a>
<header class="site-header"><div class="header-inner">
  <a class="site-name" href="${path("/")}">${h(site.title)}</a>
  <div class="header-actions js-only">
    <button type="button" id="sidebar-toggle" aria-controls="archive-sidebar" aria-expanded="false">${label("browse")}</button>
    <button type="button" id="search-open" data-i18n="search" aria-haspopup="dialog">Search</button>
    <select id="theme" aria-label="Theme" data-i18n-aria="theme">
      <option value="system" data-i18n="systemTheme">System</option>
      <option value="light" data-i18n="lightTheme">Light</option>
      <option value="dark" data-i18n="darkTheme">Dark</option>
    </select>
    <select id="ui-language" aria-label="Interface language" data-i18n-aria="uiLanguage">
      <option value="en" lang="en">English</option><option value="ja" lang="ja">日本語</option>
    </select>
  </div>
</div></header>
<div class="archive-layout">${sidebar}<main id="main-content">${content}</main></div>
${searchDialog(base)}
<dialog id="diagram-dialog" class="diagram-dialog" aria-label="Zoom diagram" data-i18n-aria="zoomDiagram">
  <form method="dialog"><label>${label("zoomLevel")} <input type="range" min="100" max="350" step="25" value="100"></label><button type="submit" data-i18n="close">Close</button></form>
  <div class="diagram-full" tabindex="0"></div>
</dialog>
</body></html>`;
}

export const pageSize = 50;
export type ListSource = Source | "all";
export const listSources: ListSource[] = ["all", "chatgpt", "codex"];

export function listPath(source: ListSource, page = 1) {
  if (source === "all") return page === 1 ? "/" : `/list/all-${page}.html`;
  return `/list/${source}-${page}.html`;
}

export const sourceName = (source: Source) => source === "chatgpt" ? "ChatGPT" : "Codex";

export function date(iso: string | undefined, detailed = false) {
  return iso ? `<time datetime="${h(iso)}">${h(detailed ? iso.slice(0, 16).replace("T", " ") + " UTC" : iso.slice(0, 10))}</time>` : "";
}

function listEntry(document: ListDocument) {
  return `<li class="conversation-entry"><a href="${h(document.url)}">
    <strong${document.untitled ? ' data-i18n="untitled"' : ""}>${h(document.title)}</strong>
    <span class="conversation-preview">${document.description ? h(document.description) : label("noOpening")}</span>
    <span class="conversation-meta">${sourceName(document.source)} <span>·</span>
      <span data-count="${document.messageCount}">${h(english[document.messageCount === 1 ? "oneMessage" : "messages"].replace("{count}", String(document.messageCount)))}</span>
      <span>·</span> ${document.published ? date(document.published) : label("dateUnavailable")}</span></a></li>`;
}

export function sidebar(base: URL, options: {
  source?: ListSource; entries?: ListDocument[]; page?: number; pages?: number; current?: string;
} = {}) {
  const { source = "all", entries, page = 1, pages = 1, current = "" } = options;
  const empty = entries?.length === 0;
  const href = (kind: ListSource, index = 1) => h(publicPath(base, listPath(kind, index)));
  const tabs = listSources.map((kind) => `<a href="${href(kind)}" data-source="${kind}"${kind === source ? ' aria-current="page"' : ""}>
    ${kind === "all" ? label("allSources") : sourceName(kind)}</a>`).join("");
  const pagination = pages > 1 ? `<nav class="pagination" aria-label="Conversation pages" data-i18n-aria="pagination">
    ${page > 1 ? `<a rel="prev" href="${href(source, page - 1)}">${label("previousPage")}</a>` : "<span></span>"}
    <span class="page-count">${page} / ${pages}</span>
    ${page < pages ? `<a rel="next" href="${href(source, page + 1)}">${label("nextPage")}</a>` : "<span></span>"}</nav>` : "";
  const filter = (id: string, name: Label, first: Label) => `<label>${label(name)}
    <select id="${id}"><option value="" data-i18n="${first}">${english[first]}</option></select></label>`;
  return `<aside id="archive-sidebar" class="${entries ? "list-page" : "detail-sidebar"}"
    data-list="${h(publicPath(base, "/list/conversations.json"))}" data-source="${source}" data-page="${page}" data-current="${h(current)}">
    <nav class="source-tabs" aria-label="Conversations" data-i18n-aria="browse">${tabs}</nav>
    <details class="archive-filters js-only"><summary data-i18n="filters">${english.filters}</summary>
      <div class="filter-grid">
        ${filter("filter-year", "yearFilter", "allYears")}
        ${filter("filter-month", "monthFilter", "allMonths")}
        ${filter("filter-model", "modelFilter", "allModels")}
        <label>${label("archiveFilter")} <select id="filter-archive">
          <option value="" data-i18n="allArchiveStates">${english.allArchiveStates}</option>
          <option value="active" data-i18n="active">${english.active}</option>
          <option value="archived" data-i18n="archived">${english.archived}</option>
        </select></label>
        <label class="star-filter"><input type="checkbox" id="filter-star"> ${label("onlyStarred")}</label>
      </div></details>
    <p id="list-status" role="status"${empty ? ' data-i18n="emptyList"' : " hidden"}>${empty ? english.emptyList : ""}</p>
    <ol id="conversation-list" class="conversation-list">${entries?.map(listEntry).join("") ?? ""}</ol>
    <button type="button" id="load-more" class="js-only load-more" data-i18n="loadMore" hidden>${english.loadMore}</button>
    ${pagination}
    ${entries ? "" : `<a class="static-list-link" href="${href("all")}">${label("returnHome")}</a>`}
  </aside>`;
}

export function archiveListPage(base: URL, documents: ListDocument[], source: ListSource, page: number) {
  const pages = Math.max(1, Math.ceil(documents.length / pageSize));
  const entries = documents.slice((page - 1) * pageSize, page * pageSize);
  return layout(base, site.title, sidebar(base, { source, page, pages, entries }), `<div class="archive-empty">
    <h1 data-i18n="browse">${english.browse}</h1>
    <p data-i18n="${entries.length ? "openConversation" : "emptyList"}">${english[entries.length ? "openConversation" : "emptyList"]}</p></div>`);
}

export function notFoundPage(base: URL) {
  return layout(base, `404 · ${site.title}`, sidebar(base), `<section class="archive-empty">
    <h1 data-i18n="notFound">${english.notFound}</h1>
    <p data-i18n="notFoundDetail">${english.notFoundDetail}</p>
    <a href="${h(publicPath(base))}" data-i18n="returnHome">${english.returnHome}</a>
  </section>`);
}
