import type { ListDocument, SearchManifest } from "../search/types.ts";
import type { Label } from "./labels.ts";

const pageSize = 50;

export async function setupSidebar(translate: (key: Label) => string) {
  const sidebar = document.querySelector<HTMLElement>("#archive-sidebar")!;
  const toggle = document.querySelector<HTMLButtonElement>("#sidebar-toggle")!;
  const tabs = [...sidebar.querySelectorAll<HTMLAnchorElement>("[data-source]")];
  const list = sidebar.querySelector<HTMLOListElement>("#conversation-list")!;
  const more = sidebar.querySelector<HTMLButtonElement>("#load-more")!;
  const status = sidebar.querySelector<HTMLElement>("#list-status")!;
  const year = sidebar.querySelector<HTMLSelectElement>("#filter-year")!;
  const month = sidebar.querySelector<HTMLSelectElement>("#filter-month")!;
  const model = sidebar.querySelector<HTMLSelectElement>("#filter-model")!;
  const archived = sidebar.querySelector<HTMLSelectElement>("#filter-archive")!;
  const starred = sidebar.querySelector<HTMLInputElement>("#filter-star")!;
  const filters = [year, month, model, archived, starred];
  let source = sidebar.dataset.source ?? "all";
  let offset = (Number(sidebar.dataset.page) - 1) * pageSize;
  let shown = pageSize;
  let items: ListDocument[];
  let matches: ListDocument[] = [];
  if (sidebar.classList.contains("list-page")) toggle.setAttribute("aria-expanded", "true");

  toggle.addEventListener("click", () => {
    const open = toggle.getAttribute("aria-expanded") !== "true";
    sidebar.classList.toggle("sidebar-open", open);
    sidebar.classList.toggle("sidebar-closed", !open);
    toggle.setAttribute("aria-expanded", String(open));
  });
  try {
    const manifestUrl = new URL(sidebar.dataset.manifest!, location.href);
    const response = await fetch(manifestUrl);
    if (!response.ok) throw new Error("Could not load list manifest");
    const manifest: SearchManifest = await response.json();
    const shared = await fetch(new URL(manifest.documents, manifestUrl));
    if (!shared.ok) throw new Error("Could not load conversations");
    items = await shared.json();
    if (!Array.isArray(items)) throw new Error("Invalid conversations");
  } catch {
    status.hidden = false;
    status.dataset.i18n = "listUnavailable";
    status.textContent = translate("listUnavailable");
    sidebar.querySelector(".archive-filters")?.remove();
    return;
  }

  const counts = (count: number) => translate(count === 1 ? "oneMessage" : "messages").replace("{count}", String(count));
  function entry(item: ListDocument) {
    const li = document.createElement("li");
    li.className = "conversation-entry";
    const link = document.createElement("a");
    link.href = item.url;
    if (item.id === sidebar.dataset.current) link.setAttribute("aria-current", "page");
    const title = document.createElement("strong");
    title.textContent = item.untitled ? translate("untitled") : item.title;
    const preview = document.createElement("span");
    preview.className = "conversation-preview";
    preview.textContent = item.description || translate("noOpening");
    const meta = document.createElement("span");
    meta.className = "conversation-meta";
    meta.textContent = `${item.source === "chatgpt" ? "ChatGPT" : "Codex"} · ${counts(item.messageCount)}`;
    if (item.published) {
      const time = document.createElement("time");
      time.dateTime = item.published;
      time.textContent = item.published.slice(0, 10);
      meta.append(" · ", time);
    } else meta.append(" · ", translate("dateUnavailable"));
    link.append(title, preview, meta);
    li.append(link);
    return li;
  }

  function render() {
    list.replaceChildren(...matches.slice(offset, offset + shown).map(entry));
    more.hidden = offset + shown >= matches.length;
    status.hidden = matches.length !== 0;
    status.textContent = matches.length ? "" : translate("emptyList");
  }

  function apply(reset = true) {
    if (reset) {
      offset = 0;
      shown = pageSize;
      sidebar.querySelector<HTMLElement>(".pagination")?.setAttribute("hidden", "");
    }
    matches = items.filter((item) => (source === "all" || item.source === source) &&
      (!year.value || item.published.slice(0, 4) === year.value) &&
      (!month.value || item.published.slice(5, 7) === month.value) &&
      (!model.value || item.models.includes(model.value)) &&
      (!archived.value || item.archived === (archived.value === "archived")) &&
      (!starred.checked || item.starred));
    render();
  }

  const years = new Set(items.map(({ published }) => published.slice(0, 4)).filter(Boolean));
  for (const value of [...years].sort().reverse()) year.add(new Option(value, value));
  for (let index = 1; index <= 12; index++) {
    const value = String(index).padStart(2, "0");
    month.add(new Option(value, value));
  }
  for (const value of [...new Set(items.flatMap(({ models }) => models))].sort()) model.add(new Option(value, value));
  for (const tab of tabs) tab.addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    source = tab.dataset.source!;
    for (const link of tabs) link.removeAttribute("aria-current");
    tab.setAttribute("aria-current", "page");
    apply();
  });
  for (const filter of filters) filter.addEventListener("change", () => apply());
  more.addEventListener("click", () => {
    const start = offset + shown;
    shown += pageSize;
    list.append(...matches.slice(start, offset + shown).map(entry));
    more.hidden = offset + shown >= matches.length;
    list.children[start]?.querySelector("a")?.focus();
  });
  document.addEventListener("interface-language", render);
  apply(false);
}
