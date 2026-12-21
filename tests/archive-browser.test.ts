import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join } from "node:path";
import { test } from "node:test";
import { search } from "../site.config.ts";
import { findBrowsers, withBrowser } from "../src/search/browsers.ts";
import { chatRecord, createBuildFixture, bodyHash, readBody } from "./build-fixture.ts";

async function exerciseArchive(base: string) {
  function check(condition: unknown, description: string) {
    if (!condition) throw new Error(description);
  }
  async function waitFor(condition: () => unknown, description: string) {
    const deadline = Date.now() + 8000;
    while (!condition()) {
      if (Date.now() >= deadline) throw new Error(description);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  const frame = document.querySelector<HTMLIFrameElement>("#conversation")!;
  const win = frame.contentWindow!;
  const doc = frame.contentDocument!;
  const url = (id: string, parameters = "") => base + "#?c=" + id + parameters;
  const branchUrl = url("chatgpt/branch");
  const go = (id: string, parameters = "") => { win.location.hash = url(id, parameters).slice(base.length); };
  const header = doc.querySelector(".site-header");
  const audit = async (): Promise<Record<string, number>> => (await fetch("/audit")).json();
  const get = <T extends HTMLElement>(selector: string) => doc.querySelector<T>(selector)!;
  await waitFor(() => get("#branch-select"), "Direct access did not render the conversation");
  const branch = get<HTMLSelectElement>("#branch-select");
  const initial = await audit();
  check(initial.branch === 1 && initial.mapping === 1 && initial.index === 1, "Direct access fetched extra bodies, mapping buckets, or shells");
  const event = (name: string) => new Event(name, { bubbles: true });
  const visible = () => [...doc.querySelectorAll<HTMLElement>("[data-message]:not([hidden])")]
    .map(({ dataset }) => dataset.message).join(" ");
  check(visible() === "user assistant", "Saved branch did not open");
  branch.value = "later";
  branch.dispatchEvent(event("change"));
  check(visible() === "user assistant later", "Descendant past saved endpoint was not restored");
  branch.value = "edited";
  branch.dispatchEvent(event("change"));
  check(visible() === "edited" && !get<HTMLElement>('[data-question="edited"]').hidden, "Edited question failed");
  go("chatgpt/branch", "&anchor=message-assistant");
  await waitFor(() => visible() === "user assistant", "Permalink did not reveal the saved path");

  get<HTMLAnchorElement>('a[href$="anchor=message-assistant-reference-1"]').click();
  check(get<HTMLDetailsElement>(".references").open, "Citation link did not expand its source");
  get<HTMLAnchorElement>('a[href$="anchor=message-assistant-heading-heading"]').click();
  check(win.location.hash.endsWith("anchor=message-assistant-heading-heading"), "Heading link did not navigate");
  get<HTMLAnchorElement>("#message-assistant [data-footnote-ref]").click();
  check(doc.getElementById(new URLSearchParams(win.location.hash.slice(2)).get("anchor")!), "Footnote target is missing");
  get<HTMLAnchorElement>("#message-assistant [data-footnote-backref]").click();
  check(doc.getElementById(new URLSearchParams(win.location.hash.slice(2)).get("anchor")!), "Footnote backlink target is missing");
  go("chatgpt/branch", "&anchor=message-edited");
  await waitFor(() => visible() === "edited", "Alternate branch permalink did not reveal its message");
  go("chatgpt/branch", "&anchor=message-assistant");
  await waitFor(() => visible() === "user assistant", "Saved branch permalink did not restore its message");
  check((await audit()).branch === 1, "Same-body anchor navigation re-fetched the body");

  const zoom = get<HTMLButtonElement>(".diagram-zoom");
  zoom.click();
  const dialog = get<HTMLDialogElement>("#diagram-dialog");
  check(dialog.open && dialog.querySelector(".diagram-full svg"), "Mermaid zoom did not open");
  dialog.close();
  await waitFor(() => Boolean(doc.querySelector(".diagram-scroll svg")), "Mermaid was not restored after closing");
  check(Boolean(get("mjx-container[jax=CHTML]")) && Boolean(get('link[href$="assets/mathjax.css"]')?.getAttribute("href")) && Boolean(get(".table-scroll table")) && Boolean(get(".shiki")),
    "Math, table, or code rendering missing");
  const image = get<HTMLImageElement>(".message-attachments img");
  image.scrollIntoView();
  await waitFor(() => image.naturalWidth > 0, "Local attachment did not decode");
  check(!doc.querySelector('img[src^="https:"]') && Boolean(get('.message-attachments a[download="example.html"]')),
    "Attachment privacy rules not applied");
  const copied: string[] = [];
  Object.defineProperty(frame.contentWindow!.navigator, "clipboard", {
    configurable: true, value: { async writeText(value: string) { copied.push(value); } },
  });
  get<HTMLButtonElement>(".copy-code").click();
  get<HTMLButtonElement>("#message-user .copy-message").click();
  await waitFor(() => copied.length === 2, "Copy buttons did not write to the clipboard");
  check(copied[0].includes("snippetToken") && copied[1].includes("日本語"), `Clipboard contents are incorrect: ${JSON.stringify(copied)}`);

  const language = get<HTMLSelectElement>("#ui-language");
  language.value = "ja";
  language.dispatchEvent(event("change"));
  check(doc.documentElement.lang === "ja" && get("[data-i18n=questions]").textContent === "質問", "Japanese UI failed");
  const theme = get<HTMLSelectElement>("#theme");
  theme.value = "dark";
  theme.dispatchEvent(event("change"));
  check(doc.documentElement.dataset.theme === "dark", "Theme did not apply");

  const sidebar = get<HTMLElement>("#archive-sidebar");
  const toggle = get<HTMLButtonElement>("#sidebar-toggle");
  const count = () => doc.querySelectorAll("#conversation-list li").length;
  const all = get<HTMLAnchorElement>('a[data-source="all"]');
  const chatgpt = get<HTMLAnchorElement>('a[data-source="chatgpt"]');
  const codexTab = get<HTMLAnchorElement>('a[data-source="codex"]');
  const more = get<HTMLButtonElement>("#load-more");
  const status = get("#list-status");
  const urls = () => [...doc.querySelectorAll<HTMLAnchorElement>("#conversation-list a")].map((link) => link.pathname + link.hash);
  const includesCodex = () => urls().some((href) => href.includes("c=codex/task"));
  check(count() === 0 && win.getComputedStyle(sidebar).display === "none",
    "Mobile sidebar did not start collapsed and empty");
  check(!Object.keys(await audit()).some((key) => /^\d+-\d+$/.test(key)), "Closed mobile sidebar requested list JSON");
  toggle.click();
  await waitFor(() => count() === 50, "Opening the mobile sidebar did not load the first 50 conversations");
  check((await audit())["1-50"] === 1, "Opening the sidebar requested an unexpected first batch");
  toggle.click();
  toggle.click();
  language.value = "en";
  language.dispatchEvent(event("change"));
  check(get("#conversation-list [data-count]").textContent === "2 messages", "English list count did not update");
  language.value = "ja";
  language.dispatchEvent(event("change"));
  check(get("#conversation-list [data-count]").textContent === "2 件のメッセージ" &&
    (await audit())["1-50"] === 1, "Language switching or reopening the sidebar reloaded the list");

  more.click();
  more.click();
  await waitFor(() => status.dataset.i18n === "listUnavailable", "Failed batch did not offer a retry");
  check(count() === 50 && more.dataset.i18n === "retry" && (await audit())["51-53"] === 1 &&
    win.location.hash.includes("c=chatgpt/branch"),
    "Failed batch lost entries, duplicated a request, or changed the current conversation");
  more.click();
  await waitFor(() => count() === 53, "Retry did not append the remaining ChatGPT conversations");
  check((await audit())["51-53"] === 2 && new Set(urls()).size === 53 && more.hidden,
    "Retry duplicated entries or left more available");

  sidebar.scrollTop = 375;
  const chatScroll = sidebar.scrollTop;
  const conversation = get(".conversation");
  codexTab.click();
  check(win.location.pathname === base && win.location.hash.includes("source=codex") && get(".conversation") === conversation,
    "Changing list source replaced the conversation");
  const deadline = Date.now() + 8000;
  while (!(await audit())["54-54"]) {
    check(Date.now() < deadline, "Codex request did not start");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  all.click();
  await waitFor(() => count() === 50, "All did not reset to the first batch");
  await fetch("/release-codex");
  await waitFor(() => frame.contentWindow!.performance.getEntriesByType("resource").some(({ name }) =>
    name.endsWith("/54-54.json.gz")), "Delayed Codex response did not finish");
  check(count() === 50 && !includesCodex() && all.getAttribute("aria-current") === "page",
    "A stale Codex response replaced the selected All tab");
  more.click();
  await waitFor(() => count() === 54, "All did not append the batch across the service boundary");
  check(includesCodex() && new Set(urls()).size === 54, "All lost or duplicated conversations at the boundary");
  codexTab.click();
  await waitFor(() => count() === 1 && includesCodex(), "Codex did not display its cached first page");
  chatgpt.click();
  await waitFor(() => count() === 53 && sidebar.scrollTop === chatScroll && !includesCodex(),
    "ChatGPT did not restore its loaded range and scroll");
  check((await audit())["1-50"] === 1 && (await audit())["51-53"] === 2 && (await audit())["54-54"] === 1 &&
    (await audit())["51-54"] === 1, "Tab changes transferred a shared or cached batch again");
  check(get<HTMLAnchorElement>("#message-user a[data-i18n=permalink]").href.includes("&source=chatgpt&anchor="),
    "Permalink did not preserve the explicit tab");

  const staticFrame = document.querySelector<HTMLIFrameElement>("#static")!;
  check(staticFrame.contentDocument!.querySelector("noscript")?.textContent?.includes("Enable JavaScript") &&
    !staticFrame.contentDocument!.querySelector("#conversation-list li"), "JavaScript-disabled notice is missing");
  const follow = (href: string) => {
    const link = doc.createElement("a");
    link.href = href;
    doc.body.append(link);
    link.click();
    link.remove();
  };
  const listLink = (id: string) => [...doc.querySelectorAll<HTMLAnchorElement>("#conversation-list a")]
    .find((link) => new URLSearchParams(link.hash.slice(2)).get("c") === id)!;
  win.scrollTo(0, 540);
  const bodyScroll = win.scrollY;
  listLink("chatgpt/archive-0").click();
  while (!(await audit()).slow) {
    check(Date.now() < deadline + 8000, "Slow body request did not start");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  check(win.getComputedStyle(sidebar).display === "none", "Selecting a conversation did not close the mobile sidebar");
  go("chatgpt/archive-1");
  await waitFor(() => get('[data-i18n=bodyUnavailable]'), "Body failure did not offer a retry");
  check(get<HTMLButtonElement>("#search-open").disabled === false, "Body failure disabled search");
  get<HTMLButtonElement>("#main-content [data-i18n=retry]").click();
  await waitFor(() => get("main h1")?.textContent === "Archived example 1", "Body retry did not recover");
  await fetch("/release-body");
  check((await audit()).cancelled === 1, "Obsolete body request was not aborted");
  check(win.scrollY === 0 && get("main h1")?.textContent === "Archived example 1" && get(".site-header") === header,
    "Rapid selection reloaded the shell, used stale content, or failed to reset scroll");
  win.history.go(-2);
  try {
    await waitFor(() => win.location.hash.includes("c=chatgpt/branch") && get(".conversation") &&
      Math.abs(win.scrollY - bodyScroll) < 1 && Math.abs(sidebar.scrollTop - chatScroll) < 1 && count() === 53,
    "Back did not restore the conversation, body scroll, or full list");
  } catch (error) {
    throw new Error(`${error} (${win.location.hash}, ${get("main h1")?.textContent}, body ${win.scrollY}/${bodyScroll}, sidebar ${sidebar.scrollTop}/${chatScroll}, rows ${count()})`);
  }
  win.history.go(2);
  await waitFor(() => win.location.hash === "#?c=chatgpt/archive-1" && get("main h1")?.textContent === "Archived example 1",
    "Forward did not restore the conversation");

  const future = url("chatgpt/archive-2");
  await fetch("/publish");
  follow(future);
  await waitFor(() => get('[data-i18n=archiveUpdated]'), "Missing data after publication did not prompt reload");
  check(get<HTMLButtonElement>("#main-content [data-i18n=reload]"), "Missing reload action");

  follow(url("chatgpt/absent"));
  await waitFor(() => get('[data-i18n=notFound]'), "Unknown conversation did not show Page not found");

  const openFrame = (src: string, width: string) => {
    const iframe = document.createElement("iframe");
    iframe.src = src;
    iframe.width = width;
    document.body.append(iframe);
    return iframe;
  };
  const direct = openFrame(branchUrl + "&source=all&anchor=message-edited", "420");
  const directDoc = () => direct.contentDocument!;
  await waitFor(() => directDoc().querySelector("#message-edited:not([hidden])"), "Direct permalink did not reveal alternate branch");
  check(!directDoc().querySelector("#conversation-list li"), "Direct mobile permalink fetched list data");
  direct.contentWindow!.location.reload();
  await waitFor(() => directDoc().querySelector("#message-edited:not([hidden])") &&
    direct.contentWindow!.performance.getEntriesByType("navigation").some((item) => (item as PerformanceNavigationTiming).type === "reload"),
  "Reload did not restore the permalink");
  direct.remove();

  const desktop = openFrame(base, "1100");
  const desktopDoc = () => desktop.contentDocument!;
  await waitFor(() => desktopDoc().querySelectorAll("#conversation-list li").length === 50, "Desktop home did not load the first batch");
  desktopDoc().querySelector<HTMLAnchorElement>('a[data-source="chatgpt"]')!.click();
  await waitFor(() => desktopDoc().querySelectorAll("#conversation-list li").length === 50, "Desktop source did not display its first batch");
  check(desktop.contentWindow!.location.hash === "#?source=chatgpt", "Desktop source URL is wrong");

  const codexFrame = openFrame(url("codex/task"), "420");
  const codexDoc = () => codexFrame.contentDocument!;
  await waitFor(() => codexDoc().querySelector(".turn-completed"), "Codex conversation did not load");
  const codex = codexDoc();
  check(Boolean(codex.querySelector(".turn-interrupted")) && Boolean(codex.querySelector(".turn-failed")) &&
    Boolean(codex.querySelector(".excerpt code")) && Boolean(codex.querySelector("[data-i18n=diffUnavailable]")) &&
    Boolean(codex.querySelector("[data-i18n=imageUnavailable]")) && codex.documentElement.lang === "ja" &&
    codex.documentElement.dataset.theme === "dark", "Codex features, language or theme did not apply to the loaded body");
  check(!codex.querySelector("#conversation-list li"), "Closed mobile Codex sidebar loaded a batch");
  codexFrame.width = "1100";
  await waitFor(() => codex.querySelectorAll("#conversation-list li").length === 1, "Widening the viewport did not load Codex");

  const searchOpen = get<HTMLButtonElement>("#search-open");
  searchOpen.click();
  const query = get<HTMLInputElement>("#search-query");
  const code = get<HTMLInputElement>("#search-code");
  const state = () => get<HTMLElement>("#search-status").dataset.state;
  async function searchFor(value: string, withCode: boolean, expected: string[]) {
    code.checked = withCode;
    query.value = value;
    query.dispatchEvent(event("input"));
    await waitFor(() => state() === "complete", `Search did not complete for ${value}`);
    const urls = [...doc.querySelectorAll("#search-results a")].map((link) => link.getAttribute("href"));
    check(JSON.stringify(urls) === JSON.stringify(expected.map((id) => url(id))),
      `Unexpected results for ${value}: ${urls}`);
  }
  await waitFor(() => state() === "recent", "Search UI did not load");
  await searchFor("日本語 responseword", false, ["chatgpt/branch"]);
  await searchFor("afterendpointtoken", false, []);
  await searchFor("snippetToken", false, []);
  await searchFor("snippetToken", true, ["chatgpt/branch"]);
  await searchFor("excerptneedle", true, ["codex/task"]);
  await searchFor("diffneedle", true, ["codex/task"]);
  code.checked = true;
  const order = get<HTMLSelectElement>("#search-order");
  order.value = "title-first";
  query.value = "Archived example";
  query.dispatchEvent(event("input"));
  await waitFor(() => state() === "complete", "Broad search did not complete");
  const links = () => [...doc.querySelectorAll<HTMLAnchorElement>("#search-results a")].map((link) => link.getAttribute("href"));
  const page = () => get("#search-page-count").textContent;
  const first = links();
  check(first.length === 20 && page() === "3ページ中 1ページ", "Broad search did not paginate");
  get<HTMLButtonElement>("#search-next").click();
  await waitFor(() => page() === "3ページ中 2ページ", "Page 2 did not load");
  const second = links();
  get<HTMLButtonElement>("#search-next").click();
  await waitFor(() => page() === "3ページ中 3ページ", "Page 3 did not load");
  check(second.length === 20 && links().length === 12 &&
    new Set([...first, ...second, ...links()]).size === 52, "Search pages lost or duplicated results");
  get<HTMLButtonElement>("#search-previous").click();
  await waitFor(() => page() === "3ページ中 2ページ", "Previous page did not load");
  check(links().join() === second.join(), "Previous returned a different page");
  const searchDialog = get<HTMLDialogElement>("#search-dialog");
  searchDialog.scrollTop = 185;
  const searchScroll = searchDialog.scrollTop;
  check(searchScroll > 0, "Search fixture did not scroll");
  await new Promise((resolve) => setTimeout(resolve, 40));
  get<HTMLAnchorElement>("#search-results a").click();
  check(!searchDialog.open, "Selecting a search result did not close search");
  await waitFor(() => get("main h1")?.textContent?.startsWith("Archived example"), "Search result did not open");
  searchOpen.click();
  check(searchDialog.open && page() === "3ページ中 2ページ" && links().join() === second.join() &&
    query.value === "Archived example" && code.checked && order.value === "title-first" && searchDialog.scrollTop === searchScroll,
  "Reopening search did not restore its query, conditions, results page, or scroll");
}

const media: Record<string, string> = {
  ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".gz": "application/gzip",
  ".png": "image/png", ".woff2": "font/woff2",
};

test("archive browsing and search work in each configured browser", { timeout: 120_000 }, async (t) => {
  const fixture = await createBuildFixture(t);
  const base = "/private/archive/";
  await fixture.configure(search, base);
  const record = chatRecord("branch", "Fixture conversation", "日本語の質問", [
    "responseword citeturn0search0", "", "## Heading", "", "[Heading link](#heading)", "", "Inline \\(x^2\\)", "",
    "| A | B |", "| --- | --- |", "| 1 | 2 |", "", "~~~js", "const snippetToken = 1;", "~~~", "",
    "~~~mermaid", "flowchart TD", "A --> B", "~~~", "", "![external](https://example.invalid/external.png)", "",
    "First note[^脚注].", "", "[^脚注]: Note text.", "", "[Download](sandbox:/mnt/data/missing.csv)",
  ].join("\n"));
  const branch = {
    ...record, is_archived: true, is_starred: true, default_model_slug: "fixture-model",
    mapping: {
      ...record.mapping,
      user: { ...record.mapping.user, message: { ...record.mapping.user.message, metadata: {
        attachments: [{ id: "file-image" }, { library_file_id: "library-html" }],
      } } },
      assistant: { ...record.mapping.assistant, message: { ...record.mapping.assistant!.message, metadata: {
        content_references: [{ type: "grouped_webpages", items: [{ refs: ["turn0search0"], url: "https://example.org", title: "Example" }] }],
      } } },
      later: { parent: "assistant", message: { author: { role: "user" },
        content: { content_type: "text", parts: ["afterendpointtoken"] } } },
      edited: { ...record.mapping.user, message: { ...record.mapping.user.message,
        content: { content_type: "text", parts: ["Edited question[^脚注].\n\n[^脚注]: Other note."] } } },
    },
  };
  await Promise.all([
    fixture.attachment("file-image.dat", Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+Wfp8AAAAASUVORK5CYII=", "base64")),
    fixture.attachment("file-html.dat", "<!doctype html><title>Download only</title>"),
    fixture.attachment("file-unused.dat", "Unreferenced file"),
    fixture.attachment("conversation_asset_file_names.json", JSON.stringify({ "file-image.dat": "pixel.png" })),
    fixture.attachment("library_files.json", JSON.stringify([{
      id: "library-html", file_id: "file-html", file_name: "example.html",
      origination_thread_id: "branch", origination_message_id: "user",
    }])),
    writeFile(join(fixture.chatgpt, "sample.json"), JSON.stringify([branch, ...Array.from({ length: 52 }, (_, index) =>
      chatRecord(`archive-${index}`, `Archived example ${index}`, "Test", undefined, 1700000000 - index))])),
    writeFile(join(fixture.codex, "sample.json"), JSON.stringify([{
      id: "task", title: "Codex example", turns: [
        { id: "u1", role: "user", input_items: [{ type: "message", content: [{ content_type: "text", text: "Question" }] }] },
        { id: "a1", role: "assistant", turn_status: "TaskTurnStatusEnum.COMPLETED", output_items: [
          { type: "message", content: [{ content_type: "text", text: "Answer" },
            { content_type: "repo_file_citation", path: "src/example.ts", line_range_start: 2, line_range_end: 2 }] },
          { type: "partial_repo_snapshot", files: [{ path: "src/example.ts", line_range_contents: [
            { line_range_start: 1, line_range_end: 3, content: ["unrelated top", "const excerptneedle = 1;", "unrelated bottom"] },
          ] }] },
          { type: "pr", pr_title: "Example PR", pr_message: "Summary", output_diff: {
            files_modified: 1, lines_added: 1, lines_removed: 2, diff: "-before\n+diffneedle",
          } },
        ] },
        { id: "a2", role: "assistant", turn_status: "TaskTurnStatusEnum.CANCELLED", output_items: [
          { type: "follow_up_diff", output_diff: { files_modified: 1 } },
        ] },
        { id: "a3", role: "assistant", turn_status: "TaskTurnStatusEnum.FAILED", output_items: [
          { type: "image_asset_pointer", asset_pointer: "sediment://file-missing" },
        ] },
      ],
    }])),
  ]);
  const built = fixture.build();
  assert.equal(built.status, 0, built.stdout + built.stderr);
  const hash = (await readdir(join(fixture.output, "list"))).find((file) => /^[a-f\d]{16}$/.test(file));
  assert.ok(hash);
  const siteJs = await readFile(join(fixture.output, "assets/site.js"), "utf8");
  assert.match(siteJs, /chatgpt:53,codex:1/);
  assert.ok(siteJs.includes(hash));
  const mappingFiles = await readdir(join(fixture.output, "body-map"));
  assert.equal(mappingFiles.length, 256);
  assert.ok(mappingFiles.every((file) => siteJs.includes(file)));
  const published = await readFile(join(fixture.output, "search/manifest.json.gz"));
  await writeFile(join(fixture.chatgpt, "broken.json"), "{");
  const broken = fixture.build();
  assert.equal(broken.status, 1);
  assert.match(broken.stderr, /Could not read archive JSON/);
  assert.deepEqual(await readFile(join(fixture.output, "search/manifest.json.gz")), published);
  const attachmentFiles = await readdir(join(fixture.output, "attachments"));
  assert.equal(attachmentFiles.length, 2);
  assert.ok(attachmentFiles.some((file) => file.endsWith(".bin")));
  const { html: chatHtml } = await readBody(fixture.output, "chatgpt/branch");
  assert.match(chatHtml, /href="[^"]+#\?c=chatgpt\/branch(?:&amp;|&#x26;)anchor=message-assistant-reference-1"/);
  assert.match(chatHtml, /href="https:\/\/example.org\/"/);
  assert.match(chatHtml, /missing\.csv.*data-i18n="fileUnavailable"/);
  assert.match(chatHtml, /data-i18n="archived"/);
  assert.match(chatHtml, /data-i18n="starred"/);
  assert.match(chatHtml, /class="message-model">fixture-model</);
  const ids = [...chatHtml.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  const { html: codexHtml } = await readBody(fixture.output, "codex/task");
  assert.doesNotMatch(codexHtml, /unrelated top|unrelated bottom/);
  assert.match(codexHtml, /src\/example.ts:L2/);

  const bodyFiles = Object.fromEntries(await Promise.all([
    ["branch", "chatgpt/branch"], ["slow", "chatgpt/archive-0"], ["retry", "chatgpt/archive-1"], ["stale", "chatgpt/archive-2"],
  ].map(async ([name, id]) => [`bodies/${await bodyHash(fixture.output, id)}.json.gz`, name])));
  const browsers = await findBrowsers(search);
  await Promise.all(browsers.map(async (browser) => {
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
    const requests: Record<string, number> = {};
    let releaseCodex!: () => void;
    const codexReady = new Promise<void>((done) => { releaseCodex = done; });
    let releaseBody!: () => void;
    const bodyReady = new Promise<void>((done) => { releaseBody = done; });
    let publishedNewer = false;
    const server = createServer(async (request, response) => {
      const url = request.url ?? "/";
      if (url === "/") {
        response.writeHead(200, { "Content-Type": "text/html" }).end(`<!doctype html><meta charset="utf-8">
          <iframe id="conversation" src="${base}#?c=chatgpt/branch" width="420" height="720"></iframe>
          <iframe id="static" sandbox="allow-same-origin" src="${base}?no-js"></iframe>
          <script src="/test.js"></script>`);
      } else if (url === "/test.js") {
        response.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" }).end(`addEventListener("load", async () => {
          try { await (${exerciseArchive})(${JSON.stringify(base)}); await fetch("/result", { method: "POST", body: "ok" }); }
          catch (error) { await fetch("/result", { method: "POST", body: String(error) }); }
        });`);
      } else if (url === "/audit") {
        response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(requests));
      } else if (url === "/release-codex") {
        releaseCodex();
        response.writeHead(204).end();
      } else if (url === "/release-body") {
        releaseBody();
        response.writeHead(204).end();
      } else if (url === "/publish") {
        publishedNewer = true;
        response.writeHead(204).end();
      } else if (url === "/result") {
        let result = "";
        for await (const chunk of request) result += chunk.toString();
        response.writeHead(204).end();
        if (result === "ok") resolve();
        else reject(new Error(result));
      } else if (url.startsWith(base)) {
        const file = url.slice(base.length).split("?")[0] || "index.html";
        const body = bodyFiles[file];
        if (body) requests[body] = (requests[body] ?? 0) + 1;
        if (file.startsWith("body-map/")) requests.mapping = (requests.mapping ?? 0) + 1;
        if (file === "index.html" && !url.includes("no-js")) requests.index = (requests.index ?? 0) + 1;
        if (body === "slow" && requests.slow === 1) {
          response.once("close", () => { if (!response.writableFinished) requests.cancelled = 1; });
          await bodyReady;
          if (response.destroyed) return;
        }
        if (body === "retry" && requests.retry === 1) {
          response.writeHead(200, { "Content-Type": "application/gzip", "Cache-Control": "no-store" }).end("Invalid gzip");
          return;
        }
        if (body === "stale" && publishedNewer) {
          response.writeHead(404, { "Cache-Control": "no-store" }).end();
          return;
        }
        const range = /^list\/[a-f\d]{16}\/(\d+-\d+)\.json\.gz$/.exec(file)?.[1];
        if (range) {
          requests[range] = (requests[range] ?? 0) + 1;
          if (range === "51-53" && requests[range] === 1) {
            response.writeHead(503, { "Cache-Control": "no-store" }).end();
            return;
          }
          if (range === "54-54") await codexReady;
        }
        try {
          let content: Buffer | string = await readFile(join(fixture.output, file));
          if (file === "index.html" && publishedNewer) {
            content = content.toString().replace(/(name="archive-data-revision" content=")[a-f0-9]+/, '$1' + "e".repeat(64));
          }
          response.writeHead(200, {
            "Content-Type": media[extname(file)] ?? "application/octet-stream", "Cache-Control": "no-store",
          }).end(content);
        } catch {
          response.writeHead(404).end();
        }
      } else {
        response.writeHead(404).end();
      }
    });
    try {
      await once(server.listen(0, "127.0.0.1"), "listening");
      const { port } = server.address() as { port: number };
      await withBrowser(browser, join(fixture.work, browser.name), search.timeout,
        new AbortController().signal, ({ visit }) => visit(`http://127.0.0.1:${port}/`, promise));
    } finally {
      const closed = new Promise<void>((done) => server.close(() => done()));
      server.closeAllConnections();
      await closed;
    }
  }));
});
