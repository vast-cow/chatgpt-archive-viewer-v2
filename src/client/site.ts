import { setupSidebar } from "./sidebar.ts";
import { setupBranches } from "./branches.ts";
import { english, japanese, messageCountLabel } from "./labels.ts";
import type { Label } from "./labels.ts";

const languageKey = "blog-interface-language";
const language = document.querySelector<HTMLSelectElement>("#ui-language")!;

function readLanguage() {
  try {
    const stored = localStorage.getItem(languageKey);
    if (stored === "ja" || stored === "en") return stored;
  } catch {
    // Browser storage can be disabled.
  }
  return /^ja(?:-|$)/i.test(navigator.language) ? "ja" : "en";
}

let labels = english;
const translate = (key: Label) => labels[key];
function setLanguage(value: string) {
  language.value = value;
  labels = value === "ja" ? japanese : english;
  document.documentElement.lang = value;
  for (const element of document.querySelectorAll<HTMLElement>("[data-i18n]")) {
    element.textContent = translate(element.dataset.i18n as Label);
  }
  for (const element of document.querySelectorAll<HTMLElement>("#conversation-list [data-count]")) {
    element.textContent = messageCountLabel(Number(element.dataset.count), translate);
  }
  for (const element of document.querySelectorAll<HTMLElement>("[data-i18n-aria]")) {
    const text = translate(element.dataset.i18nAria as Label);
    const reference = element.dataset.i18nReference;
    element.setAttribute("aria-label", reference ? text.replace("{reference}", reference) : text);
  }
  for (const option of document.querySelectorAll<HTMLOptionElement>("[data-alternate]")) {
    const suffix = option.textContent.split(" · ").slice(1).join(" · ");
    option.textContent = `${translate("alternatePath")} ${option.dataset.alternate}${suffix ? " · " + suffix : ""}`;
  }
  document.dispatchEvent(new Event("interface-language"));
}

language.addEventListener("change", () => {
  setLanguage(language.value);
  try {
    localStorage.setItem(languageKey, language.value);
  } catch {
    // The current page can still use the chosen language.
  }
});

setLanguage(readLanguage());

const searchOpen = document.querySelector<HTMLButtonElement>("#search-open")!;
const searchDialog = document.querySelector<HTMLDialogElement>("#search-dialog")!;
let openSearch: (() => void) | undefined;
searchOpen.addEventListener("click", async () => {
  searchOpen.disabled = true;
  try {
    if (!openSearch) {
      const { setupSearch } = await import("./search-ui.ts");
      openSearch = setupSearch(searchDialog, translate);
    }
    openSearch();
  } catch {
    searchDialog.querySelector("#search-status")!.textContent = translate("searchError");
    if (!searchDialog.open) searchDialog.showModal();
  } finally {
    searchOpen.disabled = false;
  }
});

const diagramDialog = document.querySelector<HTMLDialogElement>("#diagram-dialog")!;
const diagramContent = diagramDialog.querySelector<HTMLElement>(".diagram-full")!;
const diagramScale = diagramDialog.querySelector<HTMLInputElement>("input[type=range]")!;
let diagramHome: HTMLElement | undefined;
diagramDialog.addEventListener("close", () => {
  if (diagramHome && diagramContent.firstElementChild) diagramHome.append(diagramContent.firstElementChild);
  diagramHome = undefined;
});
diagramScale.addEventListener("input", () => {
  diagramContent.style.setProperty("--diagram-width", `${diagramScale.value}%`);
});

const copyTimers = new WeakMap<HTMLButtonElement, ReturnType<typeof setTimeout>>();
document.addEventListener("click", async (event) => {
  if (!(event.target instanceof Element)) return;
  const zoom = event.target.closest<HTMLButtonElement>(".diagram-zoom");
  if (zoom) {
    diagramHome = zoom.closest(".diagram")?.querySelector<HTMLElement>(".diagram-scroll") ?? undefined;
    const svg = diagramHome?.querySelector("svg");
    if (!svg) return;
    diagramScale.value = "100";
    diagramContent.style.removeProperty("--diagram-width");
    diagramContent.append(svg);
    diagramDialog.showModal();
    diagramContent.scrollTo(0, 0);
    return;
  }
  const button = event.target.closest<HTMLButtonElement>(".copy-code, .copy-message");
  if (!button) return;
  const message = button.classList.contains("copy-message");
  const copyLabel = message ? "copyMessage" : "copyCode";
  const source = message
    ? button.closest(".message")?.querySelector<HTMLTemplateElement>(".message-source")?.content
    : button.closest(".code-block")?.querySelector("code");
  if (!source) return;
  let label: Label = "copied";
  try {
    if (navigator.clipboard) await navigator.clipboard.writeText(source.textContent);
    else {
      const field = document.createElement("textarea");
      field.value = source.textContent;
      field.className = "clipboard-field";
      document.body.append(field);
      field.select();
      const copied = document.execCommand("copy");
      field.remove();
      if (!copied) throw new Error("Clipboard unavailable");
      button.focus();
    }
  } catch {
    label = "copyFailed";
  }
  clearTimeout(copyTimers.get(button));
  button.textContent = translate(label);
  button.dataset.i18n = label;
  copyTimers.set(button, setTimeout(() => {
    button.textContent = translate(copyLabel);
    button.dataset.i18n = copyLabel;
  }, 1700));
});

const theme = document.querySelector<HTMLSelectElement>("#theme")!;
function setTheme(value: string) {
  theme.value = ["light", "dark"].includes(value) ? value : "system";
  document.documentElement.dataset.theme = theme.value;
}
try { setTheme(localStorage.getItem("archive-theme") ?? "system"); }
catch { setTheme("system"); }
theme.addEventListener("change", () => {
  setTheme(theme.value);
  try { localStorage.setItem("archive-theme", theme.value); }
  catch { /* The selected theme still applies to this page. */ }
});

document.documentElement.classList.add("js");
setupBranches();
setupSidebar(translate);
