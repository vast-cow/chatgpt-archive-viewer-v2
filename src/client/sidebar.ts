import { listPath, listRange } from "../archive/list.ts";
import type { ListDocument, ListSource } from "../archive/list.ts";
import { messageCountLabel } from "./labels.ts";
import type { Label } from "./labels.ts";

declare const __ARCHIVE_CHATGPT_COUNT__: number;
declare const __ARCHIVE_CODEX_COUNT__: number;
declare const __ARCHIVE_LIST_HASH__: string;

export function setupSidebar(translate: (key: Label) => string) {
  const counts = { chatgpt: __ARCHIVE_CHATGPT_COUNT__, codex: __ARCHIVE_CODEX_COUNT__ };
  const base = new URL("../", import.meta.url);
  const sidebar = document.querySelector<HTMLElement>("#archive-sidebar")!;
  const toggle = document.querySelector<HTMLButtonElement>("#sidebar-toggle")!;
  const tabs = [...sidebar.querySelectorAll<HTMLAnchorElement>("a[data-source]")];
  const list = sidebar.querySelector<HTMLOListElement>("#conversation-list")!;
  const more = sidebar.querySelector<HTMLButtonElement>("#load-more")!;
  const status = sidebar.querySelector<HTMLElement>("#list-status")!;
  const staticLink = sidebar.querySelector<HTMLAnchorElement>(".static-list-link");
  const staticPage = sidebar.classList.contains("list-page");
  const mobile = matchMedia("(max-width: 48rem)");
  const cache = new Map<string, Promise<ListDocument[]>>();
  let openOnMobile = staticPage;
  let selection = {
    source: sidebar.dataset.source as ListSource,
    page: staticPage ? Number(sidebar.dataset.page) + 1 : 1,
    loading: false,
    failed: false,
  };

  function translated(element: HTMLElement, key: Label) {
    element.dataset.i18n = key;
    element.textContent = translate(key);
  }

  function entry(item: ListDocument) {
    const li = document.createElement("li");
    li.className = "conversation-entry";
    const link = document.createElement("a");
    link.href = item.url;
    if (item.id === sidebar.dataset.current) link.setAttribute("aria-current", "page");
    const title = document.createElement("strong");
    if (item.untitled) translated(title, "untitled");
    else title.textContent = item.title;
    const preview = document.createElement("span");
    preview.className = "conversation-preview";
    if (item.description) preview.textContent = item.description;
    else translated(preview, "noOpening");
    const meta = document.createElement("span");
    meta.className = "conversation-meta";
    const count = document.createElement("span");
    count.dataset.count = String(item.messageCount);
    count.textContent = messageCountLabel(item.messageCount, translate);
    const date = item.published ? document.createElement("time") : document.createElement("span");
    if (item.published) {
      date.setAttribute("datetime", item.published);
      date.textContent = item.published.slice(0, 10);
    } else translated(date, "dateUnavailable");
    meta.append(item.source === "chatgpt" ? "ChatGPT" : "Codex", " · ", count, " · ", date);
    link.append(title, preview, meta);
    li.append(link);
    return li;
  }

  function updateControls() {
    const { source, page, loading, failed } = selection;
    const range = listRange(counts, source, page);
    const statusLabel = loading ? "listLoading" : failed ? "listUnavailable"
      : !range && !list.childElementCount ? "emptyList" : undefined;
    status.hidden = !statusLabel;
    if (statusLabel) translated(status, statusLabel);
    else {
      delete status.dataset.i18n;
      status.textContent = "";
    }
    more.hidden = !range || (page === 1 && !failed);
    more.setAttribute("aria-disabled", String(loading));
    translated(more, failed ? "retry" : "loadMore");
    if (staticLink) staticLink.href = new URL(listPath(source, failed ? page : 1).slice(1), base).href;
  }

  function fetchPage(range: NonNullable<ReturnType<typeof listRange>>, retry: boolean) {
    const url = new URL(`list/${__ARCHIVE_LIST_HASH__}/${range.file}`, base).href;
    const existing = cache.get(url);
    if (existing) return existing;
    const request = fetch(url, { cache: retry ? "reload" : "default" }).then(async (response) => {
      if (!response.ok) throw new Error("Could not load conversations");
      const items: ListDocument[] = await response.json();
      if (!Array.isArray(items) || items.length !== range.end - range.start + 1) {
        throw new Error("Invalid conversation page");
      }
      return items;
    }).catch((error) => {
      cache.delete(url);
      throw error;
    });
    cache.set(url, request);
    return request;
  }

  async function loadPage() {
    const target = selection;
    if (target.loading) return;
    const range = listRange(counts, target.source, target.page);
    if (!range) {
      if (target.page === 1) list.replaceChildren();
      updateControls();
      return;
    }

    target.loading = true;
    updateControls();
    try {
      const items = await fetchPage(range, target.failed);
      if (selection !== target) return;
      const entries = items.map(entry);
      const focus = document.activeElement === more;
      if (target.page === 1) list.replaceChildren(...entries);
      else list.append(...entries);
      target.page++;
      target.failed = false;
      if (focus) entries[0]?.querySelector("a")?.focus();
    } catch {
      target.failed = true;
    } finally {
      target.loading = false;
      if (selection === target) updateControls();
    }
  }

  function loadWhenVisible() {
    if (selection.page === 1 && !selection.failed && (!mobile.matches || openOnMobile)) void loadPage();
  }

  toggle.setAttribute("aria-expanded", String(openOnMobile));
  toggle.addEventListener("click", () => {
    openOnMobile = !openOnMobile;
    sidebar.classList.toggle("sidebar-open", openOnMobile);
    sidebar.classList.toggle("sidebar-closed", !openOnMobile);
    toggle.setAttribute("aria-expanded", String(openOnMobile));
    loadWhenVisible();
  });
  mobile.addEventListener("change", loadWhenVisible);
  more.addEventListener("click", () => void loadPage());
  if (!staticPage) {
    for (const tab of tabs) tab.addEventListener("click", (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      const source = tab.dataset.source as ListSource;
      if (source === selection.source && selection.page <= 2 && !selection.failed) return;
      selection = { source, page: 1, loading: false, failed: false };
      for (const link of tabs) {
        if (link === tab) link.setAttribute("aria-current", "page");
        else link.removeAttribute("aria-current");
      }
      void loadPage();
    });
  }
  updateControls();
  loadWhenVisible();
}
