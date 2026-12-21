import { listSources } from "../archive/list.ts";
import { archiveUrl } from "../archive/route.ts";
import { english } from "../client/labels.ts";
import { searchOrderLabels } from "../client/search-results.ts";
import { searchManifestFile } from "../search/types.ts";
import { escapeHtml as h } from "./html.ts";
import { label, publicPath, sourceName } from "./shared.ts";

function searchDialog(base: URL) {
  const orders = Object.entries(searchOrderLabels).map(([value, key]) =>
    `<option value="${value}" data-i18n="${key}">${english[key]}</option>`).join("");
  return `<dialog id="search-dialog" class="search-dialog" data-manifest="${h(publicPath(base, `/search/${searchManifestFile}`))}" aria-labelledby="search-heading">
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

export function archiveShell(base: URL, title: string, revision: string) {
  const path = (value: string) => h(publicPath(base, value));
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<meta name="archive-data-revision" content="${h(revision)}">
<title>${h(title)}</title>
<link rel="stylesheet" href="${path("/assets/site.css")}">
<script type="module" src="${path("/assets/site.js")}"></script>
</head>
<body>
<a class="skip-link js-only" href="#main-content" data-i18n="skip">Skip to content</a>
<header class="site-header"><div class="header-inner">
  <a class="site-name" href="${path("/")}">${h(title)}</a>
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
<noscript><p class="archive-empty">${english.enableJavaScript}</p></noscript>
<div class="archive-layout js-only">${sidebar(base)}<main id="main-content" tabindex="-1"></main></div>
${searchDialog(base)}
<dialog id="diagram-dialog" class="diagram-dialog" aria-label="Zoom diagram" data-i18n-aria="zoomDiagram">
  <form method="dialog"><label>${label("zoomLevel")} <input type="range" min="100" max="350" step="25" value="100"></label><button type="submit" data-i18n="close">Close</button></form>
  <div class="diagram-full" tabindex="0"></div>
</dialog>
</body></html>`;
}

function sidebar(base: URL) {
  const tabs = listSources.map((source) => `<a href="${h(archiveUrl(base.pathname, { source }))}" data-source="${source}">
    ${source === "all" ? label("allSources") : sourceName(source)}</a>`).join("");
  return `<aside id="archive-sidebar">
    <nav class="source-tabs" aria-label="Conversations" data-i18n-aria="browse">${tabs}</nav>
    <p id="list-status" role="status" hidden></p>
    <ol id="conversation-list" class="conversation-list"></ol>
    <button type="button" id="load-more" class="load-more" data-i18n="loadMore" hidden>${english.loadMore}</button>
  </aside>`;
}
