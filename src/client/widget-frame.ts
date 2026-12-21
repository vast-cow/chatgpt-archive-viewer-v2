import { english, japanese } from "./labels.ts";
import { renderChart } from "../rich/chart.ts";
import { layoutElement, layoutIcon, layoutStyle, layoutTags } from "../rich/layout.ts";
import { svgAttributes, svgTags } from "../rich/svg.ts";
import { record } from "../rich/values.ts";
import { widgetSource } from "../rich/widget.ts";
import type { WidgetContext, WidgetNode, WidgetNotice, WidgetProgram } from "../rich/widget.ts";

const root = document.querySelector<HTMLElement>("#widget-root")!;
document.documentElement.classList.add("js");
const svgNS = "http://www.w3.org/2000/svg";

type Values = Record<string, unknown>;
type Handler = (...args: unknown[]) => unknown;
type Events = { click?: Handler; change?: Handler; submit?: Handler; choice?: unknown };
type Hooks = { value: unknown; deps?: readonly unknown[] };
type AppState = { bindings: unknown; effects: Set<Handler> };
type Special = { type: "app"; raw: string; bindings: unknown } |
  { type: "script"; raw: string; attrs: Values } | { type: "math"; value: string; display: boolean };

interface WidgetView {
  text: (value: unknown) => void;
  fragment: (index: number, fallback: string) => void;
  entries: (value: unknown) => Generator<[number, unknown]>;
  tag: (name: string, attributes: Values, children: (builder: WidgetView) => void, raw?: string, blockText?: boolean) => void;
}
type Execute = (dil: typeof DIL, gen: typeof GenUI, viewer: WidgetView) => void;

const values = new WeakMap<Element, Events>();
const controlled = new WeakMap<Element, string | boolean>();
const specials = new WeakMap<Element, Special>();
const apps = new WeakMap<Element, AppState>();
const hooks: Hooks[] = [];
let hookIndex = 0;
let groupIndex = 0;
let svgIndex = 0;
let scheduled = false;
let port: MessagePort | undefined;
let execute: Execute | undefined;
let fragments: string[] = [];
let labels = english;

const sandbox = globalThis as typeof globalThis & {
  __bindings?: unknown;
  __effect?: (callback: Handler) => void;
  MathJax?: { loader?: Values; svg?: Values; startup: { promise: Promise<unknown>; typeset?: boolean }; tex2svgPromise?: (source: string, options: Values) => Promise<HTMLElement> };
};

function showError(error: unknown) {
  const value = error instanceof Error ? error.message : String(error);
  notify({ type: "error", value: value.slice(0, 1500) });
}

function notify(message: WidgetNotice) { port?.postMessage(message); }

function planRender() {
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => {
    scheduled = false;
    render();
  });
}

const DIL = {
  useState(initial: unknown) {
    const index = hookIndex++;
    const item = hooks[index] ??= { value: typeof initial === "function" ? initial() : initial };
    return [item.value, (next: unknown) => {
      const value = typeof next === "function" ? next(item.value) : next;
      if (!Object.is(item.value, value)) {
        item.value = value;
        planRender();
      }
    }];
  },
  useMemo(create: () => unknown, dependencies?: readonly unknown[]) {
    const index = hookIndex++;
    let item = hooks[index];
    if (!item || !dependencies || item.deps?.length !== dependencies.length ||
        dependencies.some((value, i) => !Object.is(value, item.deps?.[i]))) {
      item = hooks[index] = { value: create(), deps: dependencies?.slice() };
    }
    return item.value;
  },
};

const GenUI = {
  copy: (value: unknown) => notify({ type: "copy", value: String(value ?? "") }),
  openUrl: (value: unknown) => notify({ type: "url", value: String(value ?? "") }),
  issueNewTurn: (value: unknown) => {
    const data = record(value);
    const message = data.message ?? data.text ?? data.query ?? data.prompt ?? value;
    notify({ type: "review", value: String(message ?? "") });
  },
};
Object.assign(sandbox, { DIL, GenUI });

const isOn = (value: unknown) => value === true || value === "true" || value === "";
const string = (value: unknown) => value === null || value === undefined || typeof value === "boolean" ? "" : String(value);
const func = (value: unknown) => typeof value === "function" ? value as Handler : undefined;
const set = (element: Element, name: string, value: unknown) => {
  if (typeof value === "boolean") {
    if (value) element.setAttribute(name, "");
  } else if (value !== null && value !== undefined) element.setAttribute(name, String(value));
};

function nativeAttrs(element: HTMLElement, attributes: Values, skip = new Set<string>()) {
  for (const [key, value] of Object.entries(attributes)) {
    if (skip.has(key) || !/^[a-zA-Z][\w:-]*$/.test(key) || /^on/i.test(key) && typeof value === "function") continue;
    if (key === "style" && value && typeof value === "object") {
      for (const [name, declaration] of Object.entries(value)) {
        element.style.setProperty(name.replace(/[A-Z]/g, (char) => "-" + char.toLowerCase()), string(declaration));
      }
    } else set(element, key === "className" ? "class" : key, value);
  }
}

function fragment(source: string): DocumentFragment {
  const template = document.createElement("template");
  template.innerHTML = source;
  return template.content;
}

interface Group { name: string; value: unknown; change?: Handler; disabled?: boolean }

function view(parent: Element | DocumentFragment, svg?: { scope: string }, group?: Group, layoutParent?: string): WidgetView {
  function child(element: Element, options: { svg?: { scope: string }; group?: Group; layout?: string } = {}) {
    return view(element, options.svg ?? svg, options.group ?? group, options.layout);
  }

  return {
    text(value: unknown) { if (value !== null && value !== undefined && typeof value !== "boolean") parent.append(String(value)); },
    fragment(index: number, fallback: string) {
      if (svg) parent.append(fallback);
      else parent.append(fragment(fragments[index] ?? ""));
    },
    *entries(value: unknown): Generator<[number, unknown]> {
      if (value && typeof (value as Iterable<unknown>)[Symbol.iterator] === "function") {
        let index = 0;
        for (const entry of value as Iterable<unknown>) yield [index++, entry];
      }
    },
    tag(name: string, a: Values, children: (builder: WidgetView) => void, raw?: string, blockText = false) {
      if (/^markdown:(?:p|em|strong|del|blockquote|li|table|tr|td|a|h[1-6]|[ou]l)$/.test(name)) {
        const element = document.createElement(name.slice("markdown:".length));
        if (element instanceof HTMLAnchorElement && typeof a.href === "string") {
          element.href = a.href;
          element.rel = "noreferrer";
        }
        children(child(element));
        parent.append(element);
        return;
      }
      if (name === "svg" || svg && svgTags.has(name)) {
        const scope = svg ?? { scope: `widget-svg-${++svgIndex}` };
        const element = document.createElementNS(svgNS, name);
        const parsed = document.createElement("template");
        parsed.innerHTML = `<svg${svgAttributes(a, scope.scope, true)}></svg>`;
        for (const attribute of Array.from(parsed.content.firstElementChild!.attributes)) {
          element.setAttribute(attribute.name, attribute.value);
        }
        if (name === "svg") element.classList.add("rich-svg");
        children(child(element, { svg: scope }));
        parent.append(element);
        return;
      }

      if (layoutTags.has(name)) {
        const { element: tag } = layoutElement(name, a, layoutParent, blockText);
        const element = document.createElement(tag);
        element.className = `rich-${name}`;
        element.setAttribute("style", layoutStyle(name, a));
        set(element, "id", a.id);
        set(element, "title", a.tooltip);
        set(element, "aria-label", a["aria-label"] ?? a.ariaLabel);
        if (name === "icon") { element.textContent = layoutIcon(a.name); element.setAttribute("aria-hidden", "true"); }
        else if (name === "table") {
          const tbody = document.createElement("tbody");
          children(child(tbody, { layout: name }));
          element.append(tbody);
        } else if (!["divider", "spacer"].includes(name)) {
          children(child(element, { layout: name }));
          if (!element.hasChildNodes()) element.textContent = string(a.value ?? a.text ?? a.label);
        }
        const click = func(a.onClick);
        if (click) values.set(element, { click });
        parent.append(element);
        return;
      }

      if (name === "AppBlock" || name === "script" || name === "math") {
        const element = document.createElement(name === "math" ? "span" : "div");
        if (name === "AppBlock") {
          element.className = "widget-app";
          element.dataset.widgetSpecial = "app";
          specials.set(element, { type: "app", raw: raw ?? "", bindings: a.bind });
          set(element, "aria-label", a.title);
        } else if (name === "script") {
          element.hidden = true;
          element.dataset.widgetSpecial = "script";
          specials.set(element, { type: "script", attrs: a, raw: raw ?? "" });
        } else {
          children(child(element));
          const value = string(a.value ?? a.tex) || raw?.trim() || element.textContent || "";
          element.textContent = value;
          element.className = isOn(a.display) ? "math math-display" : "math math-inline";
          element.dataset.widgetSpecial = "math";
          specials.set(element, { type: "math", value, display: isOn(a.display) });
        }
        parent.append(element);
        return;
      }

      if (name === "Chart") {
        const chart = renderChart(a.content ?? a, { data: labels.chartData, chart: labels.chart });
        if (chart) parent.append(fragment(chart.html));
        return;
      }
      if (name === "WritingBlock") {
        const element = document.createElement("section");
        element.className = "rich-writing";
        children(child(element));
        parent.append(element);
        return;
      }
      if (name === "Link" || name === "Entity" || name === "FollowUp") {
        const element = document.createElement(a.url ? "a" : "span");
        if (a.url) {
          element.className = "rich-link";
          set(element, "href", a.url);
          element.setAttribute("rel", "noreferrer");
        }
        children(child(element));
        if (!element.textContent?.trim()) element.textContent = string(a.title ?? a.value ?? a.query ?? a.url);
        parent.append(element);
        return;
      }

      if (name === "radio-group" || name === "segmented-control") {
        const element = document.createElement("div");
        const options = { name: `widget-group-${++groupIndex}`, value: a.value,
          change: func(a.onChange), disabled: isOn(a.disabled) };
        element.className = "widget-group";
        element.dataset.direction = string(a.direction);
        role(element, name === "radio-group" ? "radiogroup" : "group", a);
        if (isOn(a.block)) element.classList.add("widget-block");
        if (name === "radio-group") children(child(element, { group: options }));
        else for (const entry of Array.isArray(a.options) ? a.options : []) {
          const option = record(entry);
          const value = option.value ?? entry;
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = string(option.label ?? value);
          button.setAttribute("aria-pressed", String(Object.is(a.value, value)));
          button.disabled = options.disabled || isOn(option.disabled);
          if (options.change) values.set(button, { click: () => options.change?.(value) });
          element.append(button);
        }
        parent.append(element);
        return;
      }

      if (name === "radio" || name === "checkbox") {
        const label = document.createElement("label");
        label.className = "widget-choice";
        const input = document.createElement("input");
        input.type = name;
        if (name === "radio" && group) {
          input.name = group.name;
          input.disabled = group.disabled ?? false;
          controlled.set(input, Object.is(group.value, a.value));
        } else if (a.checked !== undefined || a.value !== undefined && name === "checkbox") {
          controlled.set(input, isOn(a.checked ?? a.value));
        }
        set(input, "value", a.value);
        set(input, "name", a.name);
        set(input, "aria-label", a["aria-label"] ?? a.ariaLabel ?? a.label);
        input.disabled ||= isOn(a.disabled);
        values.set(input, { change: func(a.onChange) ?? group?.change, choice: a.value });
        label.append(input);
        children(child(label));
        if (label.childNodes.length === 1 && a.label !== undefined) label.append(string(a.label));
        parent.append(label);
        return;
      }

      const htmlTags: Record<string, string> = {
        button: "button", pressable: "button", slider: "input", input: "input", select: "select", option: "option",
        textarea: "textarea", form: "form", popover: "details", "popover-trigger": "summary", "popover-content": "div",
        img: "img", link: "link", style: "style",
      };
      if (!Object.hasOwn(htmlTags, name)) return;
      const element = document.createElement(htmlTags[name]);
      if (name === "style") element.textContent = raw ?? "";
      else children(child(element));

      if (element instanceof HTMLButtonElement) element.type = isOn(a.submit) || a.type === "submit" ? "submit" : "button";
      if (name === "slider" && element instanceof HTMLInputElement) {
        element.type = "range";
        set(element, "min", a.min);
        set(element, "max", a.max);
        set(element, "step", a.step);
      }
      if (name === "form") element.style.cssText = layoutStyle(name, a);
      if (name === "popover-content") element.className = "widget-popover-content";
      if (name === "popover") element.className = "widget-popover";
      if (["input", "textarea", "button", "slider", "select", "pressable", "form"].includes(name)) element.classList.add("rich-control");
      if (isOn(a.block)) element.classList.add("widget-block");

      nativeAttrs(element, a, new Set(["onClick", "onChange", "onSubmit", "onInput", "style", "submit", "block", "gap",
        "options", "value", "defaultValue", "label", "ariaLabel", ...(name === "slider" ? ["type"] : [])]));
      if (a.style) nativeAttrs(element, { style: a.style });
      set(element, "aria-label", a["aria-label"] ?? a.ariaLabel ?? a.label);
      if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) {
        if (a.value !== undefined) controlled.set(element, string(a.value));
        else if (a.defaultValue !== undefined) element.value = string(a.defaultValue);
      }
      if (element instanceof HTMLSelectElement && Array.isArray(a.options)) {
        for (const entry of a.options) {
          const item = record(entry);
          const option = document.createElement("option");
          option.value = string(item.value ?? entry);
          option.textContent = string(item.label ?? item.value ?? entry);
          option.disabled = isOn(item.disabled);
          element.append(option);
        }
      }
      if (element instanceof HTMLOptionElement && a.value !== undefined) element.value = string(a.value);
      if (element instanceof HTMLButtonElement && !element.textContent?.trim() && a.label !== undefined) element.textContent = string(a.label);
      values.set(element, { click: func(a.onClick), change: func(a.onChange ?? a.onInput), submit: func(a.onSubmit) });
      parent.append(element);
    },
  };
}

function role(element: HTMLElement, name: string, a: Values) {
  element.setAttribute("role", name);
  set(element, "aria-label", a["aria-label"] ?? a.ariaLabel ?? a.label);
}

function applyControl(element: Element, value: string | boolean | undefined) {
  if (value === undefined) return;
  if (typeof value === "boolean" && element instanceof HTMLInputElement) {
    if (element.checked !== value) element.checked = value;
  } else if (typeof value === "string" &&
    (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement)) {
    if (element.value !== value) element.value = value;
  }
}

function same(old: Node, fresh: Node) {
  if (old.nodeType !== fresh.nodeType || old.nodeName !== fresh.nodeName) return false;
  if (old instanceof Element && fresh instanceof Element) {
    if (old.namespaceURI !== fresh.namespaceURI || old.id !== fresh.id ||
        old.getAttribute("data-widget-special") !== fresh.getAttribute("data-widget-special")) return false;
    const previous = specials.get(old), current = specials.get(fresh);
    if (previous?.type === "app" && current?.type === "app" && previous.raw !== current.raw) return false;
    if (previous?.type === "script" && current?.type === "script" &&
        (previous.raw !== current.raw || previous.attrs.src !== current.attrs.src)) return false;
  }
  return true;
}

function patch(container: Node, next: Node) {
  const before = Array.from(container.childNodes);
  const after = Array.from(next.childNodes);
  for (let i = 0; i < after.length; i++) {
    const old = before[i], fresh = after[i];
    if (!old || !same(old, fresh)) {
      if (old) container.replaceChild(fresh, old);
      else container.appendChild(fresh);
      initialize(fresh);
      continue;
    }
    if (!(old instanceof Element) || !(fresh instanceof Element)) {
      if (old.nodeValue !== fresh.nodeValue) old.nodeValue = fresh.nodeValue;
      continue;
    }
    for (const attr of Array.from(old.attributes)) {
      if (!fresh.hasAttribute(attr.name) && !(old instanceof HTMLDetailsElement && attr.name === "open")) old.removeAttribute(attr.name);
    }
    for (const attr of Array.from(fresh.attributes)) if (old.getAttribute(attr.name) !== attr.value) old.setAttribute(attr.name, attr.value);
    const handlers = values.get(fresh);
    if (handlers) values.set(old, handlers);
    else values.delete(old);
    const beforeSpecial = specials.get(old);
    const special = specials.get(fresh);
    if (special) specials.set(old, special);
    if (special?.type === "app") {
      const state = apps.get(old);
      if (state) {
        state.bindings = special.bindings;
        withBindings(state, () => state.effects.forEach((effect) => invoke(effect)));
      }
    } else if (special?.type === "math") {
      if (beforeSpecial?.type !== "math" || beforeSpecial.value !== special.value || beforeSpecial.display !== special.display) math(old, special);
    } else if (!special) patch(old, fresh);
    applyControl(old, controlled.get(fresh));
  }
  for (const old of before.slice(after.length)) container.removeChild(old);
}

function withBindings<T>(state: AppState, work: () => T): T {
  const bindings = sandbox.__bindings, effect = sandbox.__effect;
  sandbox.__bindings = state.bindings;
  sandbox.__effect = (callback) => { if (typeof callback === "function") state.effects.add(callback); };
  try { return work(); }
  finally {
    sandbox.__bindings = bindings;
    sandbox.__effect = effect;
  }
}

function invoke(handler: Handler | undefined, ...args: unknown[]) {
  if (!handler) return;
  try { void Promise.resolve(handler(...args)).catch(showError); }
  catch (error) { showError(error); }
}

async function activate(inert: HTMLScriptElement, state?: AppState) {
  const script = document.createElement("script");
  for (const attr of Array.from(inert.attributes)) script.setAttribute(attr.name, attr.value);
  script.text = inert.text;
  if (!inert.hasAttribute("async")) script.async = false;
  const pending = (script.src || script.type === "module") ? new Promise<void>((resolve, reject) => {
    script.addEventListener("load", () => resolve(), { once: true });
    script.addEventListener("error", () => reject(new Error("A widget script could not be loaded.")), { once: true });
  }) : undefined;
  const mount = () => inert.replaceWith(script);
  if (state && !pending) withBindings(state, mount);
  else mount();
  await pending;
}

async function activateApp(element: Element, state: AppState, raw: string) {
  element.append(fragment(raw));
  for (const script of element.querySelectorAll("script")) {
    if (!element.isConnected) return;
    await activate(script, state);
  }
}

let mathLoader: Promise<unknown> | undefined;
function math(element: Element, special: Extract<Special, { type: "math" }>) {
  element.textContent = special.value;
  element.setAttribute("aria-label", special.value);
  mathLoader ??= new Promise<void>((resolve, reject) => {
    sandbox.MathJax = {
      startup: { typeset: false } as NonNullable<typeof sandbox.MathJax>["startup"],
      loader: { load: ["input/tex", "output/svg"] },
      svg: { fontPath: "[mathjax]/output/fonts/mathjax-newcm" },
    };
    const script = document.createElement("script");
    script.src = "assets/widget-math/startup.js";
    script.onload = () => {
      const ready = sandbox.MathJax?.startup.promise;
      if (ready) void ready.then(() => resolve(), reject);
      else reject(new Error("MathJax startup is unavailable."));
    };
    script.onerror = () => reject(new Error("MathJax could not be loaded."));
    document.head.append(script);
  });
  void mathLoader.then(async () => {
    const rendered = await sandbox.MathJax?.tex2svgPromise?.(special.value, { display: special.display });
    const current = specials.get(element);
    if (rendered && element.isConnected && current?.type === "math" &&
        current.value === special.value && current.display === special.display) element.replaceChildren(rendered);
  }).catch(showError);
}

function initialize(node: Node) {
  if (!(node instanceof Element)) return;
  const special = specials.get(node);
  if (special?.type === "app") {
    const state = { bindings: special.bindings, effects: new Set<Handler>() };
    apps.set(node, state);
    void activateApp(node, state, special.raw).catch(showError);
  } else if (special?.type === "script") {
    const script = document.createElement("script");
    nativeAttrs(script, special.attrs);
    script.text = special.raw;
    script.addEventListener("error", () => showError("A widget script could not be loaded."));
    node.append(script);
  } else if (special?.type === "math") math(node, special);
  else for (const child of Array.from(node.childNodes)) initialize(child);
  applyControl(node, controlled.get(node));
}

function render() {
  try {
    hookIndex = 0;
    groupIndex = 0;
    svgIndex = 0;
    const next = document.createDocumentFragment();
    execute?.(DIL, GenUI, view(next));
    patch(root, next);
  } catch (error) { showError(error); }
}

function submit(form: HTMLFormElement, submitter?: HTMLElement) {
  if (!form.noValidate && !(submitter instanceof HTMLButtonElement && submitter.formNoValidate) && !form.reportValidity()) return;
  form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter }));
}

root.addEventListener("click", (event) => {
  const target = event.target instanceof Element ? event.target : undefined;
  for (let node = target; node && node !== root; node = node.parentElement ?? undefined) {
    const entry = values.get(node);
    if (entry?.click) { invoke(entry.click, event); break; }
  }
  if (event.defaultPrevented) return;
  const link = target?.closest<HTMLAnchorElement>("a.rich-citation[href], a.rich-link[href]");
  if (link) {
    event.preventDefault();
    notify({ type: link.classList.contains("rich-citation") ? "reference" : "url", value: link.href });
    return;
  }
  const button = target?.closest("button");
  if (button instanceof HTMLButtonElement && button.type === "submit" && button.form && values.has(button.form)) {
    event.preventDefault();
    submit(button.form, button);
  } else if (button?.classList.contains("copy-code") && !values.get(button)?.click) {
    const code = button.closest(".code-block")?.querySelector("code");
    if (code) GenUI.copy(code.textContent);
  }
});
root.addEventListener("keydown", (event) => {
  const input = event.target;
  if (event.key === "Enter" && !event.defaultPrevented && input instanceof HTMLInputElement &&
      !["checkbox", "button", "radio", "range", "submit", "reset"].includes(input.type) &&
      input.form && values.has(input.form)) {
    event.preventDefault();
    const button = input.form.querySelector<HTMLButtonElement>('button[type="submit"]:not(:disabled)');
    if (button) button.click();
    else submit(input.form);
  }
});
for (const name of ["input", "change"]) root.addEventListener(name, (event) => {
  const source = event.target;
  if (!(source instanceof HTMLInputElement || source instanceof HTMLTextAreaElement || source instanceof HTMLSelectElement)) return;
  const entry = values.get(source);
  if (!entry?.change) return;
  if (source instanceof HTMLInputElement && source.type === "radio") {
    if (name === "change" && source.checked) invoke(entry.change, entry.choice ?? source.value, event);
  } else if (source instanceof HTMLInputElement && source.type === "checkbox") {
    if (name === "change") invoke(entry.change, source.checked, event);
  } else if (source instanceof HTMLSelectElement) {
    if (name === "change") invoke(entry.change, source.multiple ? Array.from(source.selectedOptions, (item) => item.value) : source.value, event);
  } else if (name === "input") {
    const number = source instanceof HTMLInputElement && ["range", "number"].includes(source.type);
    invoke(entry.change, number && Number.isFinite(source.valueAsNumber) ? source.valueAsNumber : source.value, event);
  }
});
root.addEventListener("submit", (event) => {
  event.preventDefault();
  if (event.target instanceof HTMLFormElement) {
    const form = new FormData(event.target, event instanceof SubmitEvent ? event.submitter : undefined);
    invoke(values.get(event.target)?.submit, Object.fromEntries(form), event);
  }
});
window.addEventListener("error", (event) => showError(event.error ?? event.message));
window.addEventListener("unhandledrejection", (event) => showError(event.reason));

function setContext(context: WidgetContext) {
  labels = context.language === "ja" ? japanese : english;
  document.documentElement.lang = context.language;
  document.documentElement.dataset.theme = context.theme;
}

function boot(event: MessageEvent<{ type: string; program: WidgetProgram; context: WidgetContext }>) {
  if (self.origin !== "null" || parent === self || event.source !== parent || event.origin !== new URL(location.href).origin ||
      event.data?.type !== "archive-widget-init" || event.ports.length !== 1) return;
  window.removeEventListener("message", boot);
  port = event.ports[0];
  port.onmessage = (message: MessageEvent<WidgetContext>) => {
    setContext(message.data);
    planRender();
  };
  setContext(event.data.context);
  fragments = event.data.program.fragments;
  try {
    execute = new Function("DIL", "GenUI", "__archive_view", widgetSource(event.data.program.nodes as WidgetNode[])) as Execute;
    render();
    notify({ type: "ready" });
  } catch (error) { showError(error); }
  const resize = () => notify({ type: "size", value: Math.ceil(root.getBoundingClientRect().height) + 1 });
  new ResizeObserver(resize).observe(root);
  resize();
}
window.addEventListener("message", boot);
