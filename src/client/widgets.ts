import type { Label } from "./labels.ts";
import { webUrl } from "../rich/references.ts";
import type { WidgetContext, WidgetNotice, WidgetProgram } from "../rich/widget.ts";

type Translate = (key: Label) => string;

function interfaceContext(): WidgetContext {
  const { lang, dataset } = document.documentElement;
  return { language: lang === "ja" ? "ja" : "en", theme: dataset.theme ?? "system" };
}

async function copyValue(value: string) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(value);
  const field = document.createElement("textarea");
  field.value = value;
  field.className = "clipboard-field";
  document.body.append(field);
  field.select();
  try { if (!document.execCommand("copy")) throw new Error("Copy unavailable"); }
  finally { field.remove(); }
}

interface Session { frame: HTMLIFrameElement; port: MessagePort; timeout: ReturnType<typeof setTimeout> }

export function mountWidgets(root: HTMLElement, translate: Translate) {
  const widgets = Array.from(root.querySelectorAll<HTMLElement>(".rich-widget"));
  const controller = new AbortController();
  if (!widgets.length) return () => controller.abort();

  const sessions = new Map<HTMLElement, Session>();
  function updateInterface() {
    const context = interfaceContext();
    for (const { port, frame } of sessions.values()) {
      frame.title = translate("widget");
      port.postMessage(context);
    }
  }
  const theme = new MutationObserver(updateInterface);
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  document.addEventListener("interface-language", updateInterface, { signal: controller.signal });

  function remove(widget: HTMLElement) {
    const session = sessions.get(widget);
    if (!session) return;
    sessions.delete(widget);
    clearTimeout(session.timeout);
    session.port.onmessage = null;
    session.port.close();
    session.frame.remove();
  }

  function error(widget: HTMLElement, reason?: string) {
    const status = widget.querySelector<HTMLElement>(".rich-widget-error")!;
    status.hidden = false;
    widget.querySelector(".rich-widget-output")?.removeAttribute("aria-busy");
    status.textContent = translate("widgetError") + (reason ? " " + reason : "");
    const fallback = widget.querySelector<HTMLElement>(".rich-widget-fallback")!;
    if (fallback.firstElementChild) fallback.hidden = false;
  }

  function preview(widget: HTMLElement, mode: "copy" | "review" | "url", contents: string) {
    widget.querySelector(".rich-widget-review")?.remove();
    const panel = document.createElement("section");
    panel.className = "rich-widget-review";
    const heading = document.createElement("h4");
    const headingKey = mode === "review" ? "widgetReview" : mode === "copy" ? "widgetCopyFallback" : "widgetOpenLink";
    heading.textContent = translate(headingKey);
    heading.dataset.i18n = headingKey;
    const close = document.createElement("button");
    close.type = "button";
    close.dataset.i18n = "widgetClose";
    close.textContent = translate("widgetClose");
    close.addEventListener("click", () => panel.remove());
    panel.append(heading);
    if (mode === "url") {
      const url = webUrl(contents);
      if (!url) return;
      const link = document.createElement("a");
      link.href = url;
      link.rel = "noreferrer noopener";
      link.target = "_blank";
      link.textContent = url;
      panel.append(link);
    } else {
      const text = document.createElement("textarea");
      text.value = contents;
      text.readOnly = true;
      text.rows = 5;
      text.setAttribute("aria-label", translate(headingKey));
      const copy = document.createElement("button");
      copy.type = "button";
      copy.dataset.i18n = "widgetCopy";
      copy.textContent = translate("widgetCopy");
      copy.addEventListener("click", async () => {
        let key: Label = "copied";
        try { await copyValue(contents); }
        catch { key = "copyFailed"; text.select(); }
        copy.textContent = translate(key);
        copy.dataset.i18n = key;
      });
      panel.append(text, copy);
    }
    panel.append(close);
    widget.append(panel);
  }

  function start(widget: HTMLElement) {
    if (!root.contains(widget) || widget.closest("[hidden]")) return;
    remove(widget);
    const output = widget.querySelector<HTMLElement>(".rich-widget-output")!;
    const status = widget.querySelector<HTMLElement>(".rich-widget-error")!;
    const fallback = widget.querySelector<HTMLElement>(".rich-widget-fallback")!;
    const reset = widget.querySelector<HTMLButtonElement>("[data-widget-reset]")!;
    const payload = widget.querySelector<HTMLTemplateElement>(".rich-widget-program");
    if (!payload) return;
    reset.hidden = false;
    status.hidden = true;
    output.setAttribute("aria-busy", "true");
    fallback.hidden = false;
    widget.querySelector(".rich-widget-review")?.remove();

    const frame = document.createElement("iframe");
    const { port1, port2 } = new MessageChannel();
    frame.setAttribute("sandbox", "allow-scripts");
    frame.referrerPolicy = "no-referrer";
    frame.title = translate("widget");
    frame.className = "rich-widget-frame";
    frame.src = widget.dataset.widgetPage!;
    frame.height = "1";
    const session: Session = { frame, port: port1, timeout: setTimeout(() => error(widget), 12_000) };
    sessions.set(widget, session);
    port1.onmessage = (event: MessageEvent<WidgetNotice>) => {
      if (sessions.get(widget) !== session || !root.contains(widget)) return;
      const message = event.data;
      if (!message || typeof message !== "object") return;
      if (message.type === "size" && Number.isFinite(message.value)) {
        frame.height = String(Math.max(1, Math.min(60_000, Math.ceil(message.value))));
      } else if (message.type === "ready") {
        clearTimeout(session.timeout);
        output.removeAttribute("aria-busy");
        if (status.hidden) fallback.hidden = true;
      } else if (message.type === "error" && typeof message.value === "string") {
        clearTimeout(session.timeout);
        error(widget, message.value.slice(0, 1500));
      } else if (message.type === "copy" && typeof message.value === "string") {
        const value = message.value.slice(0, 1_000_000);
        void copyValue(value).catch(() => { if (sessions.get(widget) === session) preview(widget, "copy", value); });
      } else if (message.type === "reference" && typeof message.value === "string") {
        const href = webUrl(message.value);
        if (href) {
          const target = new URL(href);
          const search = new URLSearchParams(target.hash.slice(2));
          const current = new URLSearchParams(location.hash.slice(2));
          if (target.origin === location.origin && target.pathname === location.pathname && target.hash.startsWith("#?") &&
              search.get("c") === current.get("c") && search.get("anchor")?.startsWith("message-")) {
            location.hash = target.hash;
          }
        }
      } else if ((message.type === "url" || message.type === "review") && typeof message.value === "string") {
        const value = message.value.slice(0, 1_000_000);
        const url = message.type === "url" ? webUrl(value) : undefined;
        if (url && navigator.userActivation?.isActive) window.open(url, "_blank", "noreferrer,noopener");
        preview(widget, message.type, value);
      }
    };
    frame.addEventListener("load", () => {
      if (sessions.get(widget) !== session) return;
      try {
        const program: WidgetProgram = {
          nodes: JSON.parse(payload.content.textContent ?? ""),
          fragments: [...widget.querySelectorAll<HTMLTemplateElement>(".rich-widget-fragment")].map((item) => item.innerHTML),
        };
        frame.contentWindow?.postMessage({ type: "archive-widget-init", program, context: interfaceContext() }, "*", [port2]);
      } catch (reason) {
        clearTimeout(session.timeout);
        port2.close();
        error(widget, reason instanceof Error ? reason.message : undefined);
      }
    }, { once: true });
    output.append(frame);
  }

  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting || !(entry.target instanceof HTMLElement)) continue;
      observer.unobserve(entry.target);
      start(entry.target);
    }
  });
  for (const widget of widgets) {
    observer.observe(widget);
    widget.querySelector("[data-widget-reset]")?.addEventListener("click", () => start(widget), { signal: controller.signal });
  }

  return () => {
    controller.abort();
    observer.disconnect();
    theme.disconnect();
    for (const widget of sessions.keys()) remove(widget);
  };
}
