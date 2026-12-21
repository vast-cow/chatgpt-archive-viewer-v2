import { mountWidgets } from "./widgets.ts";
import { archiveUrl, parseArchiveRoute } from "../archive/route.ts";
import type { ArchiveRoute } from "../archive/route.ts";
import { archiveBase, hasNewArchive, loadConversation } from "./archive-data.ts";
import { setupBranches } from "./branches.ts";
import type { Label } from "./labels.ts";
import { setupSidebar } from "./sidebar.ts";
import type { SidebarView } from "./sidebar.ts";

declare const __ARCHIVE_BODY_MAP__: string;
const mappingFiles = __ARCHIVE_BODY_MAP__.split(",");

interface ArchiveView {
  body?: number;
  branch?: string;
  details?: number[];
  sidebar: SidebarView;
}

interface ArchiveEntry {
  key: string;
  view?: ArchiveView;
}

interface Destination {
  view?: ArchiveView;
  scrollToAnchor: boolean;
  reset: boolean;
}

export function setupArchive(translate: (key: Label) => string, localize: (root: ParentNode) => void) {
  const basePath = archiveBase.pathname;
  const main = document.querySelector<HTMLElement>("#main-content")!;
  const search = document.querySelector<HTMLDialogElement>("#search-dialog")!;
  const diagram = document.querySelector<HTMLDialogElement>("#diagram-dialog")!;
  const sidebar = setupSidebar(translate, localize);
  const siteTitle = document.title;
  const views = new Map<string, ArchiveView>();
  let sequence = 0;
  const createEntry = (): ArchiveEntry => ({ key: `${performance.timeOrigin}-${++sequence}` });
  let entry: ArchiveEntry = history.state?.archive ?? createEntry();
  let route = parseArchiveRoute(location.hash);
  let href = location.href;
  let destination: Destination;
  let ready = false;
  let pending: AbortController | undefined;
  let branches: ReturnType<typeof setupBranches> | undefined;
  let stopWidgets: (() => void) | undefined;
  let mathStyles: Promise<void> | undefined;

  history.scrollRestoration = "manual";

  function remember() {
    const details = [...main.querySelectorAll("details")].flatMap((element, index) => element.open ? [index] : []);
    const view: ArchiveView = { body: ready ? scrollY : undefined, branch: branches?.selected(), details, sidebar: sidebar.view() };
    views.set(entry.key, view);
    return view;
  }

  function replaceEntry(url?: string) {
    history.replaceState({ archive: entry }, "", url);
    href = location.href;
  }

  function clearAnchor() {
    if (!route.anchor) return;
    route = { ...route, anchor: undefined };
    replaceEntry(archiveUrl(basePath, route));
    sidebar.update(route);
  }

  function label<K extends keyof HTMLElementTagNameMap>(tag: K, key: Label) {
    const element = document.createElement(tag);
    element.dataset.i18n = key;
    element.textContent = translate(key);
    return element;
  }

  function showMessage(heading: Label, detail?: Label, action?: Label) {
    const section = document.createElement("section");
    section.className = "archive-empty";
    const title = label("h1", heading);
    section.append(title);
    if (detail) section.append(label("p", detail));
    if (action) {
      const button = label("button", action);
      button.type = "button";
      button.addEventListener("click", () => {
        if (action === "reload") location.reload();
        else void openBody(true);
      });
      section.append(button);
    }
    main.replaceChildren(section);
  }

  function updatePermalinks() {
    for (const link of main.querySelectorAll<HTMLAnchorElement>(`a[href^="${basePath}#?"]`)) {
      const permalink = parseArchiveRoute(link.hash);
      if (permalink.conversation === route.conversation && permalink.anchor) {
        link.href = archiveUrl(basePath, { ...permalink, source: route.source });
      }
    }
  }

  function positionBody() {
    const { view, scrollToAnchor, reset } = destination;
    if (view?.branch !== undefined) branches?.restore(view.branch);
    if (view?.details) {
      const opened = new Set(view.details);
      main.querySelectorAll("details").forEach((element, index) => { element.open = opened.has(index); });
    }
    const target = scrollToAnchor && route.anchor ? branches?.reveal(route.anchor) : undefined;
    if (view?.body !== undefined) window.scrollTo(0, view.body);
    else if (target) target.scrollIntoView();
    else if (reset) window.scrollTo(0, 0);
  }

  function loadMathStyles() {
    mathStyles ??= new Promise<void>((resolve) => {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = new URL("assets/mathjax.css", archiveBase).href;
      link.addEventListener("load", () => resolve(), { once: true });
      link.addEventListener("error", () => {
        link.remove();
        mathStyles = undefined;
        resolve();
      }, { once: true });
      document.head.append(link);
    });
    return mathStyles;
  }

  async function openBody(retry = false) {
    pending?.abort();
    pending = undefined;
    branches = undefined;
    stopWidgets?.();
    stopWidgets = undefined;
    ready = false;
    if (diagram.open) diagram.close();
    document.title = siteTitle;
    const id = route.conversation;
    if (id === undefined) {
      showMessage("browse", "openConversation");
      ready = true;
      positionBody();
      return;
    }

    const request = new AbortController();
    pending = request;
    showMessage("bodyLoading");
    if (destination.reset) window.scrollTo(0, 0);
    main.setAttribute("aria-busy", "true");
    try {
      const body = await loadConversation(id, mappingFiles, retry, request.signal);
      if (request.signal.aborted) return;
      if (body) {
        if (body.hasMath) await loadMathStyles();
        if (request.signal.aborted) return;
        main.innerHTML = body.html;
        document.title = `${body.title} · ${siteTitle}`;
        localize(main);
        branches = setupBranches(main, clearAnchor);
        stopWidgets = mountWidgets(main, translate);
        updatePermalinks();
      } else {
        showMessage("notFound", "notFoundDetail");
        document.title = `${translate("notFound")} · ${siteTitle}`;
      }
      ready = true;
      positionBody();
    } catch {
      if (request.signal.aborted) return;
      const updated = await hasNewArchive(request.signal);
      if (request.signal.aborted) return;
      if (updated) showMessage("archiveUpdated", undefined, "reload");
      else showMessage("bodyUnavailable", undefined, "retry");
    } finally {
      if (pending === request) {
        main.removeAttribute("aria-busy");
        pending = undefined;
      }
    }
  }

  function display(next: ArchiveRoute, view?: ArchiveView, openOnMobile?: boolean, repeatAnchor = false, first = false) {
    const newBody = first || next.conversation !== route.conversation;
    const scrollToAnchor = Boolean(view || newBody || repeatAnchor || route.anchor !== next.anchor);
    route = next;
    destination = { view, scrollToAnchor, reset: newBody };
    sidebar.update(route, view?.sidebar, openOnMobile);
    if (newBody) {
      main.removeAttribute("aria-busy");
      void openBody();
    } else if (ready) {
      updatePermalinks();
      positionBody();
    }
  }

  function navigate(url: URL, closeSidebar: boolean, fromSearch: boolean) {
    const next = parseArchiveRoute(url.hash);
    entry.view = remember();
    replaceEntry();
    if (fromSearch) search.close();
    const same = url.href === href;
    if (!same) {
      entry = createEntry();
      history.pushState({ archive: entry }, "", url);
      href = location.href;
    }
    const open = next.conversation === undefined ? true : closeSidebar ? false : undefined;
    display(next, undefined, open, same);
  }

  function restore() {
    const nextEntry: ArchiveEntry | undefined = history.state?.archive;
    if (href === location.href && (!nextEntry || nextEntry.key === entry.key)) return;
    remember();
    entry = nextEntry ?? createEntry();
    replaceEntry();
    const next = parseArchiveRoute(location.hash);
    display(next, views.get(entry.key) ?? entry.view, next.conversation === undefined);
  }

  document.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (!(event.target instanceof Element)) return;
    const link = event.target.closest("a");
    if (!(link instanceof HTMLAnchorElement) || !link.hasAttribute("href") || link.hasAttribute("download") || link.target) return;
    if (link.classList.contains("skip-link")) {
      event.preventDefault();
      main.focus();
      main.scrollIntoView();
      return;
    }
    if (link.origin !== archiveBase.origin || link.pathname !== basePath || link.search ||
        (link.hash && !link.hash.startsWith("#?"))) return;
    event.preventDefault();
    const fromSearch = Boolean(link.closest("#search-results"));
    navigate(new URL(link.href), fromSearch || Boolean(link.closest("#conversation-list")), fromSearch);
  });

  window.addEventListener("popstate", restore);
  window.addEventListener("hashchange", restore);
  window.addEventListener("pagehide", () => {
    entry.view = remember();
    replaceEntry();
  });

  replaceEntry();
  display(route, entry.view, route.conversation === undefined, false, true);
}
