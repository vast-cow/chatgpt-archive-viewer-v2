import { listRange, listSources } from "../archive/list.ts";
import type { ListDocument, ListSource } from "../archive/list.ts";
import { archiveUrl, conversationSource, parseArchiveRoute } from "../archive/route.ts";
import type { ArchiveRoute } from "../archive/route.ts";
import { archiveBase, fetchArchiveJson, hasNewArchive } from "./archive-data.ts";
import { messageCountLabel } from "./labels.ts";
import type { Label } from "./labels.ts";

declare const __ARCHIVE_CHATGPT_COUNT__: number;
declare const __ARCHIVE_CODEX_COUNT__: number;
declare const __ARCHIVE_LIST_HASH__: string;

interface Tab {
  source: ListSource;
  page: number;
  entries: HTMLLIElement[];
  links: Map<string, HTMLAnchorElement>;
  scroll: number;
  loading: boolean;
  failure?: "retry" | "reload";
}

export interface SidebarView {
  scroll: number;
  open: boolean;
}

export function setupSidebar(translate: (key: Label) => string, localize: (root: ParentNode) => void) {
  const counts = { chatgpt: __ARCHIVE_CHATGPT_COUNT__, codex: __ARCHIVE_CODEX_COUNT__ };
  const base = archiveBase.pathname;
  const sidebar = document.querySelector<HTMLElement>("#archive-sidebar")!;
  const toggle = document.querySelector<HTMLButtonElement>("#sidebar-toggle")!;
  const tabs = [...sidebar.querySelectorAll<HTMLAnchorElement>("a[data-source]")];
  const list = sidebar.querySelector<HTMLOListElement>("#conversation-list")!;
  const more = sidebar.querySelector<HTMLButtonElement>("#load-more")!;
  const status = sidebar.querySelector<HTMLElement>("#list-status")!;
  const mobile = matchMedia("(max-width: 48rem)");
  const cache = new Map<string, Promise<ListDocument[]>>();
  const states = new Map(listSources.map((source): [ListSource, Tab] =>
    [source, { source, page: 1, entries: [], links: new Map(), scroll: 0, loading: false }]));
  let selection = states.get("all")!;
  let current: string | undefined;
  let open = false;
  let requestedScroll: number | undefined;

  function translated(element: HTMLElement, key: Label) {
    element.dataset.i18n = key;
    element.textContent = translate(key);
  }

  function entry(item: ListDocument, tab: Tab) {
    const li = document.createElement("li");
    li.className = "conversation-entry";
    const link = document.createElement("a");
    const route = parseArchiveRoute(new URL(item.url, archiveBase).hash);
    route.source = tab.source === conversationSource(route.conversation) ? undefined : tab.source;
    link.href = archiveUrl(base, route);
    if (item.id === current) link.setAttribute("aria-current", "page");
    tab.links.set(item.id, link);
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

  function visible() {
    return !mobile.matches || open;
  }

  function saveScroll() {
    if (visible() && requestedScroll === undefined) selection.scroll = sidebar.scrollTop;
    return requestedScroll ?? selection.scroll;
  }

  function restoreScroll() {
    if (!visible() || requestedScroll === undefined) return;
    sidebar.scrollTop = requestedScroll;
    if (selection.entries.length || !listRange(counts, selection.source, selection.page)) {
      selection.scroll = sidebar.scrollTop;
      requestedScroll = undefined;
    }
  }

  function updateControls() {
    const { source, page, loading, failure } = selection;
    const range = listRange(counts, source, page);
    const statusLabel = loading ? "listLoading" : failure === "reload" ? "archiveUpdated" : failure ? "listUnavailable"
      : !range && !list.childElementCount ? "emptyList" : undefined;
    status.hidden = !statusLabel;
    if (statusLabel) translated(status, statusLabel);
    else delete status.dataset.i18n;
    more.hidden = !range || (page === 1 && !failure);
    more.setAttribute("aria-disabled", String(loading));
    translated(more, failure ?? "loadMore");
  }

  function fetchPage(range: NonNullable<ReturnType<typeof listRange>>, retry: boolean) {
    const existing = cache.get(range.file);
    if (existing) return existing;
    const request = fetchArchiveJson(`list/${__ARCHIVE_LIST_HASH__}/${range.file}`, retry).then((items) => {
      if (!Array.isArray(items) || items.length !== range.end - range.start + 1) {
        throw new Error("Invalid conversation list batch");
      }
      return items as ListDocument[];
    }).catch((error) => {
      cache.delete(range.file);
      throw error;
    });
    cache.set(range.file, request);
    return request;
  }

  async function loadPage() {
    const target = selection;
    const range = listRange(counts, target.source, target.page);
    if (target.loading || !range) return;
    target.loading = true;
    updateControls();
    try {
      const items = await fetchPage(range, target.failure === "retry");
      const entries = items.map((item) => entry(item, target));
      target.entries.push(...entries);
      target.page++;
      target.failure = undefined;
      if (selection === target) {
        const focus = document.activeElement === more;
        list.append(...entries);
        restoreScroll();
        if (focus) entries[0]?.querySelector("a")?.focus();
      }
    } catch {
      target.failure = await hasNewArchive() ? "reload" : "retry";
    } finally {
      target.loading = false;
      if (selection === target) updateControls();
    }
  }

  function loadWhenVisible() {
    restoreScroll();
    if (visible() && selection.page === 1 && !selection.failure) void loadPage();
  }

  function setOpen(value: boolean) {
    if (open && !value) saveScroll();
    open = value;
    sidebar.classList.toggle("sidebar-closed", !value);
    toggle.setAttribute("aria-expanded", String(value));
    if (value) requestedScroll ??= selection.scroll;
  }

  toggle.addEventListener("click", () => {
    setOpen(!open);
    loadWhenVisible();
  });
  mobile.addEventListener("change", () => {
    requestedScroll ??= selection.scroll;
    loadWhenVisible();
  });
  sidebar.addEventListener("scroll", saveScroll, { passive: true });
  more.addEventListener("click", () => {
    if (selection.failure === "reload") location.reload();
    else void loadPage();
  });

  return {
    view: (): SidebarView => ({ scroll: saveScroll(), open }),
    update(route: ArchiveRoute, view?: SidebarView, openOnMobile?: boolean) {
      const source = route.source ?? conversationSource(route.conversation) ?? "all";
      if (openOnMobile !== undefined || view) setOpen(view?.open ?? openOnMobile!);
      const changedTab = selection.source !== source;
      if (changedTab) {
        saveScroll();
        selection = states.get(source)!;
        requestedScroll = selection.scroll;
        list.replaceChildren(...selection.entries);
        localize(list);
      }
      if (view) requestedScroll = view.scroll;
      if (current !== route.conversation) {
        for (const state of states.values()) {
          if (current !== undefined) state.links.get(current)?.removeAttribute("aria-current");
          if (route.conversation !== undefined) state.links.get(route.conversation)?.setAttribute("aria-current", "page");
        }
        current = route.conversation;
      }
      for (const tab of tabs) {
        const tabSource = tab.dataset.source as ListSource;
        tab.href = archiveUrl(base, { ...route, source: tabSource });
        if (tabSource === source) tab.setAttribute("aria-current", "page");
        else tab.removeAttribute("aria-current");
      }
      sidebar.classList.toggle("detail-sidebar", route.conversation !== undefined);
      updateControls();
      loadWhenVisible();
    },
  };
}
