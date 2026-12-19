import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join } from "node:path";
import { findBrowsers, withBrowser } from "../src/search/browsers.ts";
import type { SearchConfig } from "../src/search/browsers.ts";
import { writeSearchData } from "../src/search/build.ts";
import type { SearchOrder } from "../src/client/search-results.ts";
import type { SearchManifest, TokenCount } from "../src/search/types.ts";

interface SearchObservation {
  query: string;
  terms: string[];
  includeCode: boolean;
  order: SearchOrder;
  urls: string[];
}

interface BrowserObservation {
  sample: TokenCount[];
  searches: SearchObservation[];
  fallback: { query: string; urls: string[] };
  recovery: { mode: string; query: string; titles: string[]; recovered: string[] }[];
}

async function observeSearch(mixed: string): Promise<BrowserObservation> {
  async function waitFor(condition: () => boolean, label: string) {
    const deadline = Date.now() + 8000;
    while (!condition()) {
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  async function pause(ms: number) {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function open(frame: HTMLIFrameElement) {
    const doc = frame.contentDocument!;
    const get = <T extends HTMLElement>(selector: string) => doc.querySelector<T>(selector)!;
    const query = get<HTMLInputElement>("#search-query");
    const code = get<HTMLInputElement>("#search-code");
    const order = get<HTMLSelectElement>("#search-order");
    const status = get("#search-status");
    const links = () => [...doc.querySelectorAll("#search-results a")].map((link) => link.getAttribute("href")!);
    const launch = get("#search-open");
    launch.click();
    await waitFor(() => links().length > 0, "recent articles");
    function input(value: string, includeCode: boolean, selected: SearchOrder) {
      code.checked = includeCode;
      order.value = selected;
      order.dispatchEvent(new Event("change"));
      query.value = value;
      query.dispatchEvent(new Event("input"));
    }
    return {
      input, links, status, code, query, launch, order, language: get<HTMLSelectElement>("#ui-language"),
      notice: get("#search-limited"), unavailable: get("#search-unavailable"),
      retry: get<HTMLButtonElement>("#search-retry"), more: get<HTMLButtonElement>("#search-more"), dialog: get<HTMLDialogElement>("#search-dialog"),
      marks: (selector = "") => [...doc.querySelectorAll(`#search-results ${selector} mark`)].map((mark) => mark.textContent),
    };
  }

  const segmenter = new Intl.Segmenter("ja", { granularity: "word" });
  const termsFor = (text: string) => [...segmenter.segment(
    text.normalize("NFKC").replace(/\p{Script=Latin}+/gu, (latin) => latin.toLowerCase()),
  )].map(({ segment }) => segment).filter((token) => /[\p{L}\p{N}]/u.test(token));
  const counts = new Map<string, number>();
  for (const token of termsFor(mixed)) counts.set(token, (counts.get(token) ?? 0) + 1);
  const live = await open(document.querySelector<HTMLIFrameElement>("#live")!);
  function expectStatus(state: string, message: string) {
    if (live.status.dataset.state !== state || live.status.textContent !== message) {
      throw new Error(`Expected ${state}: ${message}, got ${live.status.dataset.state}: ${live.status.textContent}`);
    }
  }
  function expectCount() {
    while (!live.more.hidden) live.more.click();
    const count = live.links().length;
    if (new Set(live.links()).size !== count) throw new Error("Duplicate articles in result count.");
    expectStatus("complete", count === 0 ? "No matching conversations." : count === 1 ? "1 conversation found" : `${count} conversations found`);
  }
  expectStatus("recent", "Browse conversations");
  if (live.links().length !== 20 || live.status.getAttribute("aria-live") !== "polite") {
    throw new Error("The initial search view lost its recent articles or live status.");
  }
  live.input("iostream", false, "title-first");
  expectStatus("searching", "Searching full text…");
  await waitFor(() => live.status.dataset.state === "complete", "code excluded");
  expectStatus("complete", "No matching conversations.");
  live.code.checked = true;
  live.code.dispatchEvent(new Event("change"));
  await waitFor(() => live.status.dataset.state === "complete", "code included");
  expectStatus("complete", "1 conversation found");
  if (live.links().length !== 1) throw new Error("The result count disagrees with code search.");
  if (live.marks().length) throw new Error("A code-only match highlighted visible text.");
  live.language.value = "ja";
  live.language.dispatchEvent(new Event("change"));
  expectStatus("complete", "1件の会話が見つかりました");
  live.language.value = "en";
  live.language.dispatchEvent(new Event("change"));
  expectStatus("complete", "1 conversation found");
  live.input("Ｌｉｎｕｘ　ＤＮＳ", false, "title-first");
  expectStatus("searching", "1 title match · Searching full text…");
  if (live.marks("a").join(" ") !== "Linux DNS" || live.marks("p").join(" ") !== "Linux") {
    throw new Error("The provisional highlights did not preserve title and description text.");
  }
  await waitFor(() => live.status.dataset.state === "complete", "normalized highlights");
  live.input("Linux-DNS", false, "title-first");
  if (live.marks().length) throw new Error("Worker tokens appeared before full-text search.");
  await waitFor(() => live.status.dataset.state === "complete", "segmented highlights");
  if (!live.marks("a").includes("DNS") || !live.marks("p").includes("Linux") || live.marks("mark").length) {
    throw new Error("Worker tokens did not highlight the title and description cleanly.");
  }

  const searches: SearchObservation[] = [];
  for (const order of ["full-text-first", "title-first", "relevance"] as const) {
    const query = "DNS";
    if (order === "full-text-first") {
      live.input(query, false, order);
      expectStatus("searching", "2 title matches · Searching full text…");
      await waitFor(() => live.status.dataset.state === "complete", order);
    } else {
      live.order.value = order;
      live.order.dispatchEvent(new Event("change"));
    }
    expectStatus("complete", "3 conversations found");
    expectCount();
    searches.push({ query, terms: termsFor(query), includeCode: false, order, urls: live.links() });
  }
  for (const [index, query] of ["Linux", "DNS 構築", "systemd 構", "C++", "WSL --import", ".gitignore",
    "/etc/hosts", "systemd-resolved", "bash apt", "Python スクリプト", "構", "Ｌｉｎｕｘ"].entries()) {
    for (const includeCode of [false, true]) {
      const order = (["full-text-first", "title-first", "relevance"] as const)[index % 3];
      live.input(query, includeCode, order);
      await waitFor(() => live.status.dataset.state === "complete", query);
      expectCount();
      searches.push({ query, terms: termsFor(query), includeCode, order, urls: live.links() });
    }
  }

  const limited = await open(document.querySelector<HTMLIFrameElement>("#limited")!);
  const query = "Linux";
  limited.input(query, false, "title-first");
  if (limited.status.dataset.state !== "title-only" || limited.status.textContent !== `${limited.links().length} title matches`) {
    throw new Error("Title search fallback did not display its count.");
  }
  if (!limited.code.disabled || limited.notice.hidden ||
      !limited.notice.querySelector("[lang=ja]")?.textContent ||
      !limited.notice.querySelector("[lang=en]")?.textContent) {
    throw new Error("Title-only search did not disable code or show the bilingual notice.");
  }
  if (!limited.retry.hidden) throw new Error("Unsupported-browser search offered a retry.");

  const staleFrame = document.createElement("iframe");
  staleFrame.src = "./stale/";
  const staleLoaded = new Promise<void>((resolve) => staleFrame.addEventListener("load", () => resolve(), { once: true }));
  document.body.append(staleFrame);
  await staleLoaded;
  const stale = await open(staleFrame);
  const pendingId = () => Number(staleFrame.contentDocument!.documentElement.dataset.pendingId);
  const respond = (data: object) => staleFrame.contentWindow!.dispatchEvent(new CustomEvent("worker-response", { detail: data }));
  for (const obsolete of [{ hits: [{ id: "cpp-example", score: 100 }], terms: ["mDNS"] }, { error: "Obsolete failure" }]) {
    const previous = pendingId();
    stale.input("++", false, "title-first");
    await waitFor(() => pendingId() > (previous || 0), "obsolete request");
    const id = pendingId();
    stale.input("DNS", false, "title-first");
    respond({ id, ...obsolete });
    if (stale.status.dataset.state !== "searching" || stale.links().length !== 2 ||
        !stale.retry.hidden || stale.marks().includes("mDNS")) {
      throw new Error("An outdated Worker response replaced the current count or highlights.");
    }
    await waitFor(() => pendingId() > id, "current request");
    respond({ id: pendingId(), hits: [], terms: ["dns"] });
    await waitFor(() => stale.status.dataset.state === "complete", "current result");
    if (stale.status.textContent !== "2 conversations found" || !stale.unavailable.hidden) {
      throw new Error("The current Worker response did not survive the obsolete request.");
    }
  }
  staleFrame.remove();

  const recovery: BrowserObservation["recovery"] = [];
  for (const mode of ["creation", "runtime", "startup-timeout", "response-timeout", "fetch", "unsupported", "manifest", "documents"]) {
    const frame = document.createElement("iframe");
    frame.src = `./${mode}/`;
    const loaded = new Promise<void>((resolve) => frame.addEventListener("load", () => resolve(), { once: true }));
    document.body.append(frame);
    await loaded;
    const doc = frame.contentDocument!;
    const attempts = () => Number(doc.documentElement.dataset.workerAttempts ?? 0);
    if (mode === "manifest" || mode === "documents") {
      const launch = doc.querySelector<HTMLButtonElement>("#search-open")!;
      const retry = doc.querySelector<HTMLButtonElement>("#search-retry")!;
      const status = doc.querySelector("#search-status")!;
      launch.click();
      await waitFor(() => !retry.hidden, `${mode} load error`);
      if (status.textContent !== "Search could not load. Please try again.") throw new Error(`Missing ${mode} load error`);
      if (!doc.querySelector<HTMLElement>("#search-unavailable")!.hidden || attempts() !== 0) {
        throw new Error(`${mode} failure was treated as a Worker failure`);
      }
      doc.querySelector<HTMLDialogElement>("#search-dialog")!.close();
      await pause(50);
      launch.click();
      if (retry.hidden || status.textContent !== "Search could not load. Please try again.") {
        throw new Error(`${mode} retried on reopening the dialog.`);
      }
      retry.click();
      await waitFor(() => !!doc.querySelector("#search-results a") && retry.hidden, `${mode} recovery`);
      frame.remove();
      continue;
    }

    const ui = await open(frame);
    const queryValue = () => ui.query.value;
    ui.input("Linux", true, "title-first");
    if (mode === "unsupported") {
      await waitFor(() => !ui.notice.hidden, "Worker unsupported notification");
      if (!ui.code.disabled || ui.code.checked || !ui.retry.hidden || !ui.unavailable.hidden) {
        throw new Error("An unsupported Worker did not enter title-only mode.");
      }
      frame.remove();
      continue;
    }

    await waitFor(() => !ui.unavailable.hidden, `${mode} fallback`);
    if (queryValue() !== "Linux" || JSON.stringify(ui.links()) !== JSON.stringify(limited.links()) ||
        !ui.code.disabled || ui.code.checked ||
        ui.retry.hidden || !ui.notice.hidden || !ui.unavailable.querySelector("[lang=ja]")?.textContent ||
        !ui.unavailable.querySelector("[lang=en]")?.textContent) {
      throw new Error(`${mode} did not preserve title search with the bilingual retry notice`);
    }
    if (mode !== "creation" && doc.documentElement.dataset.workerTerminated !== "true") {
      throw new Error(`${mode} did not terminate the failed Worker`);
    }

    const nextQuery = "DNS";
    ui.input(nextQuery, false, "title-first");
    ui.dialog.close();
    await waitFor(() => !ui.dialog.open, `${mode} dialog close`);
    await pause(50); // Let the queued close event clear the previous request.
    ui.launch.click();
    await waitFor(() => ui.dialog.open && ui.links().length > 0, `${mode} title search`);
    await pause(250);
    if (attempts() !== 1 || queryValue() !== nextQuery || ui.retry.hidden) {
      throw new Error(`${mode} retried without user action or lost the current query`);
    }
    const titles = ui.links();
    ui.retry.click();
    await waitFor(() => attempts() === 2 && ui.status.dataset.state === "complete" && ui.links().length > titles.length,
      `${mode} full-text recovery`);
    if (queryValue() !== nextQuery || ui.code.disabled || !ui.unavailable.hidden || !ui.retry.hidden) {
      throw new Error(`${mode} did not restore the normal search controls`);
    }
    recovery.push({ mode, query: nextQuery, titles, recovered: ui.links() });
    frame.remove();
  }
  for (const mode of ["updates", "legacy", "incompatible"]) {
    const frame = document.createElement("iframe");
    frame.src = `./${mode}/`;
    const loaded = new Promise<void>((resolve) => frame.addEventListener("load", () => resolve(), { once: true }));
    document.body.append(frame);
    await loaded;
    const ui = await open(frame);
    ui.input("DNS", false, "title-first");
    await waitFor(() => !ui.retry.hidden, `${mode} index failure`);
    const titles = ui.links().join(" ");
    const checkOldTitles = () => {
      if (ui.status.dataset.state !== "title-only" || ui.links().join(" ") !== titles ||
          !ui.marks().includes("DNS") || !ui.code.disabled) {
        throw new Error(`${mode} changed the current title results during recovery.`);
      }
    };
    checkOldTitles();
    if (mode === "updates") {
      for (const step of ["manifest", "new metadata", "invalid metadata"]) {
        ui.retry.click();
        if (!ui.retry.hidden) throw new Error("Retry remained available during an update request.");
        await waitFor(() => !ui.retry.hidden, `${step} retry failure`);
        checkOldTitles();
      }
      ui.input("Linux", false, "relevance");
    }
    ui.retry.click();
    ui.input("DNS", false, "title-first");
    checkOldTitles();
    if (mode === "incompatible") {
      await waitFor(() => ui.status.textContent!.includes("Reload the page"), "incompatible format prompt");
      checkOldTitles();
      ui.language.value = "ja";
      ui.language.dispatchEvent(new Event("change"));
      if (!ui.status.textContent!.includes("ページを再読み込みしてください") || !ui.retry.hidden) {
        throw new Error("The incompatible format did not offer a localized reload prompt.");
      }
    } else {
      await waitFor(() => ui.status.dataset.state === "complete", `${mode} updated results`);
      if (ui.links().join(" ") !== "/new-title.html /new-body.html" ||
          ui.status.textContent !== "2 conversations found" || ui.code.disabled || !ui.retry.hidden) {
        throw new Error(`${mode} did not switch to the updated metadata and index together.`);
      }
    }
    ui.dialog.close();
    await pause(50);
    ui.launch.click();
    await waitFor(() => mode === "incompatible" ? ui.status.textContent!.includes("ページを再読み込みしてください")
      : ui.status.dataset.state === "complete", `${mode} reopened results`);
    frame.remove();
  }
  return { sample: [...counts], searches, recovery, fallback: { query, urls: limited.links() } };
}

function setUpWorkerFailure(mode: string) {
  const RealWorker = Worker;
  const state = document.documentElement.dataset;
  const realTimeout = window.setTimeout;
  if (mode.endsWith("timeout")) {
    const fasterTimeout: Window["setTimeout"] = (handler, delay, ...args) =>
      realTimeout(handler, delay === 15_000 ? 300 : delay, ...args);
    Object.defineProperty(window, "setTimeout", { value: fasterTimeout });
  }
  function createWorker(url: string | URL, options?: WorkerOptions) {
    const attempt = Number(state.workerAttempts ?? 0) + 1;
    state.workerAttempts = String(attempt);
    if (attempt > 1 || mode === "fetch") {
      const worker = new RealWorker(url, options);
      const terminate = worker.terminate.bind(worker);
      worker.terminate = () => {
        state.workerTerminated = "true";
        terminate();
      };
      return worker;
    }
    if (mode === "creation") throw new Error("Cannot create Worker");
    const worker = new EventTarget();
    if (mode === "stale") {
      window.addEventListener("worker-response", (event) =>
        worker.dispatchEvent(new MessageEvent("message", { data: (event as CustomEvent).detail })));
    }
    if (mode !== "startup-timeout") {
      setTimeout(() => worker.dispatchEvent(new MessageEvent("message", {
        data: { ready: true, fullText: mode !== "unsupported" },
      })), 0);
    }
    return Object.assign(worker, {
      postMessage({ id }: { id: number }) {
        state.pendingId = String(id);
        if (mode === "runtime") setTimeout(() => worker.dispatchEvent(new ErrorEvent("error")), 0);
      },
      terminate() { state.workerTerminated = "true"; },
    });
  }
  globalThis.Worker = createWorker as unknown as typeof Worker;
}

const mediaTypes: Record<string, string> = {
  ".css": "text/css", ".html": "text/html", ".js": "text/javascript", ".json": "application/json",
};

export async function checkBrowserSearch(config: SearchConfig, base: URL, output: string, work: string, mixed: string) {
  const html = (await readFile(join(output, "index.html"), "utf8"))
    .replaceAll(`"${base.pathname}assets/`, '"./assets/')
    .replace(`"${base.pathname}search/manifest.json"`, '"/sidebar-search/manifest.json"')
    .replace(`"${base.pathname}search/manifest.json"`, '"./search/manifest.json"');
  const browsers = await findBrowsers(config);
  const published: SearchManifest = JSON.parse(await readFile(join(output, "search/manifest.json"), "utf8"));
  const updatedSearch = join(work, "updated-search");
  const empty = { title: [], description: [], headings: [], body: [], code: [] };
  const updated = await writeSearchData(updatedSearch, [
    { ...empty, id: "new-title", title: [["dns", 1]] },
    { ...empty, id: "new-body", body: [["dns", 1]] },
  ], [
    { id: "new-title", title: "DNS after publication", description: "", published: "", url: "/new-title.html" },
    { id: "new-body", title: "Another new article", description: "", published: "", url: "/new-body.html" },
  ]);
  const updatedFiles = new Set([updated.documents, ...updated.text.map(({ file }) => file)]);
  return Promise.all(browsers.map(async (browser) => {
    let loadedFullText = false;
    const requests = new Map<string, number>();
    const requestCount = (mode: string, file: string) => requests.get(`${mode}/${file}`) ?? 0;
    const failedIndexes = new Set<string>();
    let processResult: (observation: BrowserObservation) => void;
    let processError: (error: Error) => void;
    const result = new Promise<BrowserObservation>((resolve, reject) => {
      processResult = resolve;
      processError = reject;
    });
    const server = createServer(async (request, response) => {
      function reply(contents: string, type: string) {
        response.writeHead(200, { "Content-Type": `${type}; charset=utf-8` }).end(contents);
      }
      try {
        if (request.url === "/") {
          return reply('<!doctype html><iframe id="live" src="./live/"></iframe>' +
            '<iframe id="limited" src="./limited/"></iframe><script type="module" src="./test.js"></script>', "text/html");
        }
        if (request.url === "/test.js") {
          return reply(`addEventListener("load", async () => {
            try {
              const observation = await (${observeSearch})(${JSON.stringify(mixed)});
              await fetch("/result", { method: "POST", body: JSON.stringify({ observation }) });
            } catch (error) {
              await fetch("/result", { method: "POST", body: JSON.stringify({ error: String(error) }) });
            }
          });`, "text/javascript");
        }
        if (request.url === "/result" && request.method === "POST") {
          const chunks: Buffer[] = [];
          for await (const chunk of request) chunks.push(chunk);
          const { observation, error } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          response.writeHead(204).end();
          if (error) processError(new Error(error));
          else processResult(observation);
          return;
        }
        if (request.url?.startsWith("/sidebar-search/")) {
          const file = request.url.slice("/sidebar-search/".length);
          if (file === "manifest.json" || file === published.documents) {
            return reply(await readFile(join(output, "search", file), "utf8"), "application/json");
          }
        }
        const mode = /^\/(live|limited|stale|creation|runtime|startup-timeout|response-timeout|fetch|unsupported|manifest|documents|updates|legacy|incompatible)\/(?:(assets|search)\/([\w.-]+)|(setup\.js))?$/
          .exec(request.url ?? "");
        if (mode) {
          const [, name, directory, file, setupScript] = mode;
          const versionTest = ["updates", "legacy", "incompatible"].includes(name);
          if (!directory) {
            const setup = 'localStorage.clear(); localStorage.setItem("blog-interface-language", "en");' +
              (name === "limited" ? "Intl.Segmenter = undefined;" :
                (versionTest || ["live", "manifest", "documents"].includes(name) ? "" : `(${setUpWorkerFailure})(${JSON.stringify(name)});`));
            if (setupScript) return reply(setup, "text/javascript");
            return reply(html.replace("</head>", '<script src="./setup.js"></script></head>'), "text/html");
          }
          const count = requestCount(name, file) + 1;
          requests.set(`${name}/${file}`, count);
          if (name === "limited" && (/^search-worker/.test(file) || /^(text|code)-/.test(file))) loadedFullText = true;
          if ((name === "fetch" || versionTest) && /^text-/.test(file) && !failedIndexes.has(name)) {
            failedIndexes.add(name);
            response.writeHead(503, { "Cache-Control": "no-store" }).end();
            return;
          }
          if ((file === "manifest.json" && ((name === "manifest" && count === 1) || (name === "updates" && count === 2))) ||
              (name === "documents" && file === published.documents && count === 1) ||
              (name === "updates" && file === updated.documents && count === 1)) {
            response.writeHead(503, { "Cache-Control": "no-store" }).end();
            return;
          }
          if (file === "manifest.json") {
            const manifest = !versionTest || count === 1 ? published
              : name === "incompatible" ? { ...published, version: published.version + 1 } : updated;
            response.setHeader("Cache-Control", "public, max-age=3600");
            return reply(JSON.stringify(name === "legacy" ? { ...manifest, generation: undefined } : manifest), "application/json");
          }
          if (name === "updates" && file === updated.documents && count === 2) {
            return reply("[{}]", "application/json");
          }
          if (versionTest && updatedFiles.has(file)) {
            return reply(await readFile(join(updatedSearch, file), "utf8"), "application/json");
          }
          return reply(await readFile(join(output, directory, file), "utf8"), mediaTypes[extname(file)]);
        }
        response.writeHead(404).end();
      } catch {
        response.writeHead(500).end();
      }
    });
    try {
      await once(server.listen(0, "127.0.0.1"), "listening");
      const { port } = server.address() as { port: number };
      const observation = await withBrowser(browser, join(work, `ui-${browser.name}`), config.timeout,
        new AbortController().signal, ({ visit }) => visit(`http://127.0.0.1:${port}/`, result));
      for (const [mode, manifests, oldDocuments, newDocuments] of [
        ["live", 1, 1, 0], ["fetch", 2, 1, 0], ["updates", 5, 1, 3], ["legacy", 2, 1, 1],
        ["incompatible", 2, 1, 0], ["manifest", 2, 1, 0], ["documents", 2, 2, 0],
      ] as const) {
        if (requestCount(mode, "manifest.json") !== manifests ||
            requestCount(mode, published.documents) !== oldDocuments || requestCount(mode, updated.documents) !== newDocuments) {
          throw new Error(`${browser.name}: unexpected manifest or metadata requests in ${mode}`);
        }
      }
      return { ...observation, name: browser.name, fallback: { ...observation.fallback, loadedFullText } };
    } finally {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections();
      await closed;
    }
  }));
}
