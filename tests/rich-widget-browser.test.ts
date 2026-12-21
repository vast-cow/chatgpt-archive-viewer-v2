import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, join } from "node:path";
import { test } from "node:test";
import { search, siteBase } from "../site.config.ts";
import { mathFontPackage } from "../src/build/math-cache.ts";
import { findBrowsers, withBrowser } from "../src/search/browsers.ts";
import { chatRecord, createBuildFixture, readBody } from "./build-fixture.ts";

const fixture = [
  "Introductory fixture prose.",
  "",
  "{@body const [value, setValue] = DIL.useState(2)}",
  '{@body const [mode, setMode] = DIL.useState("a")}',
  "{@body const [text, setText] = DIL.useState('initial')}",
  "{@body const [check, setCheck] = DIL.useState(false)}",
  '{@body const brace = /[}]/.test("}"); /* a closing brace } in a comment */}',
  "{@body const doubled = DIL.useMemo(() => value * (mode === 'b' ? 3 : 2), [value, mode])}",
  '<card gap={2}>',
  '<title>Calculation widget</title>',
  '<text id="total">**{`Total ${brace ? doubled : 0}`}**</text>',
  '<text id="constant">**{1 + 2}**</text>',
  '<slider aria-label="Synthetic slider" min={1} max={10} step={1} value={value} onChange={setValue}/>',
  '<segmented-control aria-label="Synthetic modes" value={mode} onChange={setMode} options={[{value:"a",label:"A"},{value:"b",label:"B"}]}/>',
  '<radio-group value={mode} onChange={setMode}><radio value="a">Mode A</radio><radio value="b">Mode B</radio></radio-group>',
  '<checkbox checked={check} onChange={setCheck}>Enabled</checkbox>',
  '<form onSubmit={({address})=>GenUI.issueNewTurn({text:`Review ${doubled}; ${check}; ${text}; ${address}`})}>',
  '<input name="address" value={text} onChange={setText}/>',
  '<textarea value={text} onChange={setText}/>',
  '<select value={mode} onChange={setMode}><option value="a">First choice</option><option value="b">Second choice</option></select>',
  '<button submit>Make message</button>',
  '</form>',
  '<pressable onClick={()=>GenUI.copy(`Copy ${doubled}`)}>Copy calculation</pressable>',
  '<button data-action="open" onClick={()=>GenUI.openUrl("https://example.test/document")}>Open resource</button>',
  '<popover><popover-trigger>Open details</popover-trigger><popover-content>Popover example</popover-content></popover>',
  '<svg viewBox="0 0 40 20"><rect x="0" y="0" width={doubled} height="10"/></svg>',
  '<math value={String.raw`\\frac{${doubled}}{2}`}/>',
  '<math>x^2</math>',
  '<Chart content={{chartType:"bar", yAxisMax:30, xKey:"x", series:[{dataKey:"value"}], data:[{x:"Y",value:doubled}]}}/>',
  '<AppBlock title="Bound example" bind={{doubled}}><p id="binding"></p>',
  '<script>const binding = document.getElementById("binding"); const refresh = () => binding.textContent = "Bound " + globalThis.__bindings.doubled; refresh(); globalThis.__effect(refresh);</script>',
  '</AppBlock>',
  '<script src={location.origin + "/fixture-resource.js"}/>',
  '</card>',
  '',
  '<box><text>{(()=>{throw new Error("Intentional widget failure")})()}</text></box>',
  '',
  '~~~html',
  '<AppBlock><script>throw new Error("Markdown script executed")</script></AppBlock>',
  '~~~',
].join("\n");

function inspectSandbox() {
  const root = document.querySelector("#widget-root")!;
  const send = (data: object) => window.top!.postMessage({ probe: true, ...data }, "*");
  function report(serial: number) {
    const inaccessible = (read: () => unknown) => {
      try { read(); return false; } catch { return true; }
    };
    send({ serial, total: root.querySelector("#total strong")?.textContent, bound: root.querySelector("#binding")?.textContent,
      bar: root.querySelector(".rich-svg rect")?.getAttribute("width"),
      chart: root.querySelector(".rich-chart td")?.textContent,
      math: root.querySelectorAll("mjx-container svg").length === 2,
      constant: root.querySelector("#constant strong")?.textContent,
      mathState: { value: root.querySelector("[data-widget-special=math]")?.outerHTML.slice(0, 300),
        scripts: [...document.scripts].map(x => x.src).filter(Boolean),
        api: typeof (globalThis as typeof globalThis & { MathJax?: { tex2svgPromise?: unknown } }).MathJax?.tex2svgPromise },
      ready: document.querySelector("#external-resource")?.textContent,
      externalPicture: (document.querySelector("#external-resource img") as HTMLImageElement | null)?.naturalWidth,
      remoteStyle: getComputedStyle(root).getPropertyValue("--fixture-style").trim(),
      remoteFont: document.querySelector("#external-resource")?.getAttribute("data-font-loaded"),
      theme: document.documentElement.dataset.theme,
      dark: getComputedStyle(document.body).colorScheme,
      rootWidth: root.getBoundingClientRect().width,
      appWidth: root.querySelector(".rich-card")?.getBoundingClientRect().width,
      language: document.documentElement.lang,
      popover: root.querySelector("details.widget-popover")?.hasAttribute("open"),
      isolated: inaccessible(() => parent.document.body) && inaccessible(() => parent.localStorage.length) &&
        inaccessible(() => localStorage.length) && inaccessible(() => parent.location.href),
      mainData: root.textContent?.includes("PRIVATE PARENT MARKER"),
    });
  }
  window.addEventListener("message", (event) => {
    if (event.source !== top || event.data?.type !== "fixture-command") return;
    const element = event.data.selector ? root.querySelector(event.data.selector) as HTMLInputElement | null : null;
    if (element) {
      if (event.data.activity === "click") element.click();
      else {
        element.value = event.data.value;
        element.dispatchEvent(new Event(event.data.activity, { bubbles: true }));
      }
    }
    setTimeout(() => report(event.data.serial), 40);
  });
}

async function exercise(base: string, external: string) {
  const check = (condition: unknown, description: string) => { if (!condition) throw new Error(description); };
  const pause = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
  async function waitFor<T>(read: () => T, description: string) {
    for (let i = 0; i < 175; i++) {
      const result = read();
      if (result) return result;
      await pause();
    }
    throw new Error(description);
  }
  const shell = document.querySelector<HTMLIFrameElement>("iframe")!;
  const viewer = shell.contentDocument!;
  await waitFor(() => viewer.querySelector(".rich-widget"), "Conversation did not render");
  const main = viewer.querySelector<HTMLElement>("main")!;
  let widget = main.querySelector<HTMLElement>(".rich-widget")!;
  const select = (selector: string, value: string) => {
    const field = viewer.querySelector<HTMLSelectElement>(selector)!;
    field.value = value;
    field.dispatchEvent(new Event("change", { bubbles: true }));
  };
  let n = 0;
  async function query(f: HTMLIFrameElement, selector?: string, activity?: string, value?: string) {
    const serial = ++n;
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timeout = setTimeout(() => { window.removeEventListener("message", receive); reject(new Error("Sandbox probe timed out")); }, 4500);
      const receive = (event: MessageEvent) => {
        if (event.source === f.contentWindow && event.origin === "null" && event.data?.probe && event.data.serial === serial) {
          clearTimeout(timeout);
          window.removeEventListener("message", receive);
          resolve(event.data);
        }
      };
      window.addEventListener("message", receive);
      f.contentWindow!.postMessage({ type: "fixture-command", serial, selector, activity, value }, "*");
    });
  }
  check(widget.querySelector("[data-i18n=widgetWarning]")?.textContent?.includes("automatically"), "Execution warning missing");
  check(!widget.querySelector("iframe"), "Offscreen widget started before entering the viewport");
  widget.scrollIntoView({ block: "center" });
  let frame = await waitFor(() => widget.querySelector("iframe"), "Widget did not start on viewport entry");
  await waitFor(() => widget.querySelector<HTMLElement>(".rich-widget-fallback")?.hidden, "Widget did not report ready");
  let report = await query(frame);
  for (let i = 0; i < 30 && (!report.ready || !report.externalPicture || !report.remoteStyle || !report.remoteFont || !report.math); i++) {
    await pause(50);
    report = await query(frame);
  }
  check(report.total === "Total 4" && report.bound === "Bound 4" && report.bar === "4" && report.chart === "4", "Initial state or AppBlock render disagreed");
  check(report.constant === "3", "A static expression inside a live widget disappeared");
  check(report.math, `Dynamic MathJax output did not render: ${JSON.stringify(report.mathState)} ${widget.querySelector(".rich-widget-error")?.textContent}`);
  check(report.ready === "external API OK" && Number(report.externalPicture) > 0 && report.remoteStyle === "loaded" && report.remoteFont === "yes",
    `External script, API, CSS, font or image failed: ${JSON.stringify(report)} (${external})`);
  check(report.isolated && !report.mainData && frame.contentDocument === null && frame.sandbox.value === "allow-scripts",
    "Widget had DOM, location, storage or data access outside its sandbox");

  report = await query(frame, 'input[type="range"]', "input", "6");
  check(report.total === "Total 12" && report.bound === "Bound 12" && report.bar === "12" && report.chart === "12", "Slider failed to recalculate or redraw");
  report = await query(frame, ".widget-group button:nth-child(2)", "click");
  check(report.total === "Total 18" && report.bound === "Bound 18", "Segmented control or memo failed");
  report = await query(frame, 'input[type="radio"][value="a"]', "click");
  check(report.total === "Total 12", "Radio group failed");
  report = await query(frame, "select", "change", "b");
  check(report.total === "Total 18", "Select failed");
  await query(frame, 'input[type="checkbox"]', "click");
  await query(frame, "textarea", "input", "edited");
  await query(frame, "button[type=submit]", "click");
  const draft = await waitFor(() => widget.querySelector<HTMLTextAreaElement>(".rich-widget-review textarea"), "Generated message was not available for review");
  check(draft.value === "Review 18; true; edited; edited", "Form data or state was lost");
  const copied: string[] = [];
  Object.defineProperty(shell.contentWindow!.navigator, "clipboard", {
    configurable: true, value: { async writeText(value: string) { copied.push(value); } },
  });
  widget.querySelector<HTMLButtonElement>(".rich-widget-review [data-i18n=widgetCopy]")!.click();
  await waitFor(() => copied.includes(draft.value), "Generated message copy failed");
  await query(frame, "button.rich-control:not([type=submit]):not([data-action])", "click");
  await waitFor(() => copied.includes("Copy 18"), "GenUI.copy did not reach the clipboard");
  await query(frame, '[data-action="open"]', "click");
  check(widget.querySelector<HTMLAnchorElement>(".rich-widget-review a")?.href === "https://example.test/document", "GenUI.openUrl did not surface the archived link");
  report = await query(frame, "details.widget-popover > summary", "click");
  check(report.popover, "Popover did not open");

  for (const [width, theme, value] of [
    [1180, "light", "3"], [1180, "dark", "4"], [390, "light", "5"], [390, "dark", "6"],
  ] as const) {
    shell.style.width = width + "px";
    select("#theme", theme);
    select("#ui-language", theme === "dark" ? "ja" : "en");
    await pause(150);
    report = await query(frame, 'input[type="range"]', "input", value);
    check(report.theme === theme && report.dark === theme && report.language === (theme === "dark" ? "ja" : "en"),
      "Widget theme or interface language did not update");
    check(Number(report.rootWidth) <= width && Number(report.appWidth) <= Number(report.rootWidth), "Widget overflowed its viewport");
    check(report.total === `Total ${3 * Number(value)}`, "Widget interaction failed after changing size or theme");
  }

  const old = frame;
  widget.querySelector<HTMLButtonElement>("[data-widget-reset]")!.click();
  frame = await waitFor(() => {
    const next = widget.querySelector("iframe");
    return next && next !== old ? next : null;
  }, "Restart did not create a new iframe");
  await waitFor(() => widget.querySelector<HTMLElement>(".rich-widget-fallback")?.hidden, "Restart did not finish");
  report = await query(frame);
  check(!old.isConnected && report.total === "Total 4", "Restart did not clear widget state");
  const failing = main.querySelectorAll<HTMLElement>(".rich-widget")[1];
  failing.scrollIntoView({ block: "center" });
  await waitFor(() => failing.querySelector(".rich-widget-error")?.textContent?.includes("Intentional widget failure"), "Widget error did not surface");
  check(main.querySelectorAll(".rich-widget").length === 2 && !main.querySelector("script"), "Markdown script was activated");

  const media = document.createElement("iframe");
  const mediaUrl = new URL(base + "media.html", location.href);
  mediaUrl.hash = encodeURIComponent(JSON.stringify({ url: external + "/media-picture.svg", alt: "Synthetic image" }));
  media.src = mediaUrl.href;
  media.setAttribute("sandbox", "allow-scripts");
  document.body.append(media);
  let mediaLoaded = false;
  for (let i = 0; i < 30 && !mediaLoaded; i++) {
    await pause(60);
    mediaLoaded = (await fetch(external + "/media-loaded").then((reply) => reply.text())) === "yes";
  }
  check(mediaLoaded, "Dedicated media page did not retrieve its external image");
  media.remove();

  const heartbeat = async () => Number(await fetch(external + "/heartbeat-count").then((reply) => reply.text()));
  const live = await heartbeat();
  await pause(350);
  check(await heartbeat() > live, "The running widget stopped sending test heartbeats early");
  shell.contentWindow!.location.hash = "#?c=chatgpt/other";
  await waitFor(() => main.textContent?.includes("PRIVATE PARENT MARKER"), "Conversation did not switch");
  check(!main.querySelector(".rich-widget-frame") && !frame.isConnected, "Old iframe survived conversation switch");
  await pause(275);
  const detached = await heartbeat();
  await pause(300);
  check(await heartbeat() === detached, "A detached widget continued to request external data");
  shell.contentWindow!.location.hash = "#?c=chatgpt/widgets";
  await waitFor(() => main.querySelector(".rich-widget"), "Conversation did not restore");
  widget = main.querySelector<HTMLElement>(".rich-widget")!;
  widget.scrollIntoView({ block: "center" });
  frame = await waitFor(() => widget.querySelector("iframe"), "Reopened conversation did not start a fresh widget");
  await waitFor(() => widget.querySelector<HTMLElement>(".rich-widget-fallback")?.hidden, "Reopened widget did not finish");
  check((await query(frame)).total === "Total 4", "State crossed conversation navigation");
}

test("isolated rich widgets run and update in the configured browsers", { timeout: 150_000 }, async (t) => {
  const { directory, archive, output, build } = await createBuildFixture(t);
  const prefix = siteBase().pathname;
  const records = [chatRecord("widgets", "Widget example", "Spacing.\n\n" + "Archive text above widgets.\n\n".repeat(85), fixture),
    chatRecord("other", "Other conversation", "PRIVATE PARENT MARKER")];
  await writeFile(join(archive, "chatgpt", "widgets.json"), JSON.stringify(records));
  const built = build();
  assert.equal(built.status, 0, built.stderr || built.stdout || built.error?.message);
  const body = await readBody(output, "chatgpt/widgets");
  assert.doesNotMatch(body.html, /<script>throw new Error|archiverichplaceholder/);
  assert.equal((body.html.match(/<section class="rich-widget"/g) ?? []).length, 2);

  let mediaLoaded = false;
  let heartbeats = 0;
  const font = await readFile(join(dirname(mathFontPackage), "chtml", "woff2", "mjx-ncm-b.woff2"));
  const remote = createServer((request, response) => {
    response.setHeader("Access-Control-Allow-Origin", "*");
    response.setHeader("Cache-Control", "no-store");
    const type = request.url;
    if (type === "/resource.css") {
      response.setHeader("Content-Type", "text/css");
      response.end('@font-face { font-family: FixtureFont; src: url("/fixture.woff2") } #widget-root { --fixture-style: loaded; }');
    } else if (type === "/fixture.woff2") {
      response.setHeader("Content-Type", "font/woff2");
      response.end(font);
    } else if (type === "/media-loaded") {
      response.end(mediaLoaded ? "yes" : "no");
    } else if (type === "/heartbeat-count") {
      response.end(String(heartbeats));
    } else if (type === "/heartbeat") {
      heartbeats++;
      response.end();
    } else if (type === "/picture.svg" || type === "/media-picture.svg") {
      if (type === "/media-picture.svg") mediaLoaded = true;
      response.setHeader("Content-Type", "image/svg+xml");
      response.end('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="5"><rect width="4" height="5" fill="red"/></svg>');
    } else if (type === "/data") {
      response.setHeader("Content-Type", "text/plain");
      response.end("external API OK");
    } else if (type === "/remote.js") {
      response.setHeader("Content-Type", "text/javascript");
      const origin = JSON.stringify(`http://127.0.0.1:${(remote.address() as { port: number }).port}`);
      response.end(`
const fixtureOrigin = ${origin};
const fixtureRoot = document.querySelector("#widget-root");
const fixtureStyle = document.createElement("link");
fixtureStyle.rel = "stylesheet";
fixtureStyle.href = fixtureOrigin + "/resource.css";
document.head.append(fixtureStyle);
const fixtureBox = document.createElement("div");
fixtureBox.id = "external-resource";
const fixtureImage = document.createElement("img");
fixtureImage.src = fixtureOrigin + "/picture.svg";
fixtureBox.append(fixtureImage);
document.body.append(fixtureBox);
fetch(fixtureOrigin + "/data").then(r => r.text()).then(value => fixtureBox.append(value));
fixtureStyle.onload = () => document.fonts.load('12px FixtureFont').then(fonts => {
  if (fonts.length) fixtureBox.setAttribute("data-font-loaded", "yes");
});
setInterval(() => fetch(fixtureOrigin + "/heartbeat"), 120);`);
    } else response.writeHead(404).end();
  }).listen(0, "127.0.0.1");
  await once(remote, "listening");
  t.after(() => { remote.close(); });
  const external = `http://127.0.0.1:${(remote.address() as { port: number }).port}`;
  let resolveResult: (value: string) => void;
  const server = createServer(async (request, response) => {
    const path = new URL(request.url!, "http://localhost").pathname;
    if (path === "/result" && request.method === "POST") {
      let result = "";
      for await (const chunk of request) result += String(chunk);
      response.end();
      resolveResult(result);
      return;
    }
    if (path === "/probe.js") {
      response.setHeader("Content-Type", "text/javascript");
      return response.end(`(${inspectSandbox.toString()})();`);
    }
    if (path === "/fixture-resource.js") {
      response.setHeader("Content-Type", "text/javascript");
      return response.end(`const remoteScript = document.createElement("script"); remoteScript.src = ${JSON.stringify(external + "/remote.js")}; document.head.append(remoteScript);`);
    }
    if (path === "/runner") {
      response.setHeader("Content-Type", "text/html");
      return response.end(`<!doctype html><meta charset="utf-8"><body><script>
        const viewer = document.createElement("iframe");
        viewer.style.cssText = "width:800px;height:690px;border:0";
        viewer.addEventListener("load", async () => {
          try { await (${exercise.toString()})(${JSON.stringify(prefix)}, ${JSON.stringify(external)}); await fetch("/result", {method:"POST",body:"ok"}); }
          catch (error) { await fetch("/result", {method:"POST",body:String(error) + " " + String(error.stack || "")}); }
        }, {once:true});
        viewer.src = ${JSON.stringify(prefix + "#?c=chatgpt/widgets")};
        document.body.append(viewer);
      </script>`);
    }
    if (!path.startsWith(prefix)) return response.writeHead(404).end();
    const file = path.slice(prefix.length) || "index.html";
    const contents = await readFile(join(output, file)).catch(() => undefined);
    if (!contents) return response.writeHead(404).end();
    const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
      ".gz": "application/gzip", ".wasm": "application/wasm" };
    response.setHeader("Content-Type", types[extname(file)] ?? "application/octet-stream");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.end(file === "widget.html" ? String(contents).replace("</head>", '<script defer src="/probe.js"></script></head>') : contents);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const runner = `http://127.0.0.1:${(server.address() as { port: number }).port}/runner`;
  for (const browser of await findBrowsers(search)) {
    await t.test(browser.name, async () => {
      mediaLoaded = false;
      const result = new Promise<string>((resolve) => { resolveResult = resolve; });
      const value = await withBrowser(browser, join(directory, "widget-" + browser.name), 30_000,
        AbortSignal.timeout(35_000), ({ visit }) => visit(runner, result));
      assert.equal(value, "ok");
    });
  }
});
