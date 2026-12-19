import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { search } from "../site.config.ts";
import type { ListDocument } from "../src/archive/list.ts";
import { pathSegment } from "../src/archive/types.ts";
import { findBrowsers, withBrowser } from "../src/search/browsers.ts";
import { collectPostings, intersectPostings, restoreIndex } from "../src/search/engine.ts";
import type { ConversationDetails, SearchManifest } from "../src/search/types.ts";
import { chatRecord, createBuildFixture } from "./build-fixture.ts";

const browserConfig = { ...search, browsers: { chrome: true, chromium: false, firefox: false, webkitgtk: false } };
const base = "/private/exports/";
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

function attachedRecord(text: string) {
  const record = chatRecord("shared", "Shared ChatGPT", text);
  Object.assign(record.mapping.user.message, { metadata: {
    attachments: [{ id: "file-shared" }, { id: "file-common" }],
  } });
  return record;
}

function codexRecord(id: string, text: string, updatedAt: string) {
  return { id, title: "Codex sample", updated_at: updatedAt, turns: [{
    id: "user", role: "user", input_items: [{ type: "message", content: [{ content_type: "text", text }] }],
  }] };
}

async function writeExport(directory: string, chat: ReturnType<typeof chatRecord>[][],
  codex: ReturnType<typeof codexRecord>[] = [], assets: Record<string, string> = {},
) {
  await mkdir(directory, { recursive: true });
  const logical: Record<string, { files: string[] }> = {
    "conversations.json": { files: [] }, "codex.json": { files: [] },
  };
  for (const [index, records] of chat.entries()) {
    // Put the splits in a different order from their names.
    const name = `chat-${chat.length - index}.json`;
    logical["conversations.json"].files.push(name);
    await writeFile(join(directory, name), JSON.stringify(records));
  }
  if (codex.length) {
    logical["codex.json"].files.push("codex.json");
    await writeFile(join(directory, "codex.json"), JSON.stringify(codex));
  }
  for (const [name, contents] of Object.entries(assets)) {
    logical[name] = { files: [name] };
    await writeFile(join(directory, name), contents);
  }
  await writeFile(join(directory, "export_manifest.json"), JSON.stringify({ logical_files: logical }));
}

async function emptyFixture(t: TestContext) {
  const fixture = await createBuildFixture(t);
  await Promise.all([rm(fixture.chatgpt, { recursive: true }), rm(fixture.codex, { recursive: true }),
    fixture.configure(browserConfig, base)]);
  return fixture;
}

test("discovery accepts manifest-owned directories and rejects missing, nested-only, invalid and mixed inputs", async (t) => {
  const { archive, directory, output, buildArchive } = await emptyFixture(t);
  const unrelated = join(directory, "outside");
  const record = chatRecord("conventional", "Conventional", "Expected input");
  await writeExport(unrelated, [[record]]);
  await symlink(unrelated, join(archive, "linked"), "dir");
  await writeFile(join(archive, "readme.txt"), "Unrelated file");
  function failsWith(pattern: RegExp) {
    const result = buildArchive();
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, pattern);
  }
  failsWith(/No archive exports found/);
  const child = join(archive, "child");
  await writeExport(join(child, "nested"), [[record]]);
  failsWith(/Could not open archive export "child"/);
  await writeFile(join(child, "export_manifest.json"), '{"logical_files":{"conversations.json":{"files":[null]}}}');
  failsWith(/Invalid manifest entry for conversations\.json/);
  await rm(child, { recursive: true });

  const sites = join(archive, "sites");
  await writeExport(sites, [[chatRecord("site-only", "Sites", "Excluded from conversations")]]);
  const sitesManifest = await readFile(join(sites, "export_manifest.json"), "utf8");
  const manifest = join(archive, "export_manifest.json");
  await writeExport(archive, [[record]], [], { "sites/export_manifest.json": sitesManifest });
  const built = buildArchive();
  assert.equal(built.status, 0, built.stdout + built.stderr);
  const outputPage = join(output, "chatgpt/conventional.html");
  const before = await readFile(outputPage, "utf8");
  const searchPath = join(output, "search/manifest.json");
  const beforeSearch = await readFile(searchPath, "utf8");
  assert.deepEqual(await readdir(join(output, "chatgpt")), ["conventional.html"]);
  const rootManifest = await readFile(manifest, "utf8");
  await writeExport(child, [[record]]);
  failsWith(/Cannot mix a direct archive export with child input directory "child"/);
  await rm(child, { recursive: true });
  await writeExport(archive, [[record, record]], [], { "sites/export_manifest.json": sitesManifest });
  failsWith(/Duplicate conversation URL \/chatgpt\/conventional\.html/);
  await writeFile(manifest, rootManifest);
  assert.equal(await readFile(outputPage, "utf8"), before);
  assert.equal(await readFile(searchPath, "utf8"), beforeSearch);
  assert.equal(await readFile(join(sites, "export_manifest.json"), "utf8"), sitesManifest);
});

test("multiple exports preserve every page, isolate attachments, and update the lists and caches", { timeout: 120_000 }, async (t) => {
  const { archive, cache, output, work, buildArchive } = await emptyFixture(t);
  const high = join(archive, "仕事 export");
  const middle = join(archive, "z personal");
  const low = join(archive, "2026-12-19");
  const identical = chatRecord("identical", "Identical copy", "Identicalneedle");
  const encoded = chatRecord("日本語/id", "Encoded ID", "Encodedneedle");
  const literal = chatRecord("shared~2", "Literal suffix ID", "Literalneedle");
  const common = "Same attachment content everywhere";
  const assets = (text: string) => ({
    "file-shared.dat": text, "file-common.dat": common,
    "conversation_asset_file_names.json": JSON.stringify({ "file-shared.dat": text + ".txt" }),
  });
  const old = 1700000000;
  const latest = 1800000000;
  await writeExport(high, [[chatRecord("old", "Older", "Older", undefined, old), attachedRecord("Upperneedle"), literal],
    [encoded, identical]], [codexRecord("shared", "Uppercodex", "2020-01-01"), codexRecord("next", "Next", "2030-01-01")],
  assets("Upper attachment"));
  function build(hits: number, regenerated: number) {
    const result = buildArchive();
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, new RegExp(`Conversation render cache: ${hits} hits, ${regenerated} regenerated`));
    return result.stdout;
  }
  build(0, 7);
  assert.match(await readFile(join(output, "chatgpt/shared.html"), "utf8"), /Upperneedle/);

  await writeExport(low, [[attachedRecord("Lowerneedle")]], [], {
    "conversation_asset_file_names.json": '{"file-shared.dat":"Missing file.txt"}',
  });
  await writeExport(middle, [[attachedRecord("Middleneedle"), identical, encoded,
    chatRecord("latest", "Latest", "Latest", undefined, latest)]], [codexRecord("shared", "Middlecodex", "2026-01-01")],
  assets("Middle attachment"));
  build(7, 6);
  const logs = build(13, 0);
  assert.match(logs, /Search segmentation chrome .*: 13 cached, 0 to segment/);

  const encodedId = pathSegment(encoded.id);
  const literalId = pathSegment(literal.id);
  const ordered = ["chatgpt/latest", "chatgpt/shared", `chatgpt/${literalId}`, `chatgpt/${encodedId}`, "chatgpt/identical",
    "chatgpt/shared~2", "chatgpt/identical~2", `chatgpt/${encodedId}~2`, "chatgpt/shared~3", "chatgpt/old",
    "codex/shared", "codex/next", "codex/shared~2"];
  const url = (id: string) => base + id + ".html";
  const page = (id: string) => readFile(join(output, id + ".html"), "utf8");
  async function list(ids: string[]) {
    const html = await readFile(join(output, "index.html"), "utf8");
    assert.deepEqual([...html.matchAll(/class="conversation-entry"><a href="([^"]+)"/g)].map((match) => match[1]), ids.map(url));
    const listDirectory = join(output, "list");
    const hash = (await readdir(listDirectory)).find((name) => /^[a-f0-9]{16}$/.test(name))!;
    const json: ListDocument[] = JSON.parse(await readFile(join(listDirectory, hash, `1-${ids.length}.json`), "utf8"));
    assert.deepEqual(json.map(({ id, url }) => [id, url]), ids.map((id) => [id, url(id)]));
  }
  await list(ordered);
  const searchDirectory = join(output, "search");
  async function searchFor(term: string) {
    const manifest: SearchManifest = JSON.parse(await readFile(join(searchDirectory, "manifest.json"), "utf8"));
    const details: ConversationDetails[] = (await Promise.all(manifest.details.map(async (file) =>
      JSON.parse(await readFile(join(searchDirectory, file), "utf8"))))).flat();
    const indexes = await Promise.all(manifest.text.map(async ({ file }) =>
      restoreIndex<number>("text", await readFile(join(searchDirectory, file), "utf8"))));
    return intersectPostings(await collectPostings([term], async () => indexes)).map(({ id }) => details[id].url).sort();
  }
  assert.deepEqual(await searchFor("upperneedle"), [url("chatgpt/shared")]);
  assert.deepEqual(await searchFor("middleneedle"), [url("chatgpt/shared~2")]);
  assert.deepEqual(await searchFor("lowerneedle"), [url("chatgpt/shared~3")]);
  assert.deepEqual(await searchFor("identicalneedle"), ["chatgpt/identical", "chatgpt/identical~2"].map(url));
  assert.deepEqual(await searchFor("middlecodex"), [url("codex/shared~2")]);
  for (const [id, text] of [["chatgpt/shared", "Upper"], ["chatgpt/shared~2", "Middle"]]) {
    const html = await page(id);
    assert.ok(html.includes(`${text}needle`));
    assert.ok(html.includes(`data-current="${id}"`));
    for (const content of [text + " attachment", common]) {
      const file = digest(content) + ".bin";
      assert.ok(html.includes(`href="${base}attachments/${file}"`));
      assert.equal(await readFile(join(output, "attachments", file), "utf8"), content);
    }
    assert.ok(html.includes(`download="${text} attachment.txt"`));
  }
  assert.equal((await readdir(join(output, "attachments"))).length, 3);
  const missing = await page("chatgpt/shared~3");
  assert.match(missing, /Lowerneedle[\s\S]*Missing file\.txt.*data-i18n="fileUnavailable"/);
  assert.doesNotMatch(missing, /\/attachments\//);
  await checkBrowsing(output, work, ordered.map(url));

  await rm(high, { recursive: true });
  build(3, 3);
  const remaining = ["chatgpt/latest", "chatgpt/shared", "chatgpt/identical", `chatgpt/${encodedId}`, "chatgpt/shared~2", "codex/shared"];
  await list(remaining);
  assert.match(await page("chatgpt/shared"), /Middleneedle/);
  assert.match(await page("chatgpt/shared~2"), /Lowerneedle/);
  await assert.rejects(page("chatgpt/shared~3"), { code: "ENOENT" });
  assert.deepEqual(await searchFor("upperneedle"), []);
  assert.deepEqual(await searchFor("middleneedle"), [url("chatgpt/shared")]);
  assert.deepEqual(await searchFor("lowerneedle"), [url("chatgpt/shared~2")]);
  for (const directory of ["render/conversations", "search/chrome", "search/icu4x"]) {
    assert.deepEqual((await readdir(join(cache, directory))).sort(), remaining.map((id) => digest(id) + ".json").sort());
  }
  build(6, 0);
});

async function exerciseMultipleExports(base: string, ordered: string[]) {
  const frame = document.querySelector<HTMLIFrameElement>("iframe")!;
  const doc = () => frame.contentDocument!;
  const list = () => [...doc().querySelectorAll<HTMLAnchorElement>("#conversation-list a")];
  function check(condition: unknown, message: string) {
    if (!condition) throw new Error(message);
  }
  async function waitFor(condition: () => unknown, message: string) {
    const deadline = Date.now() + 8000;
    while (!condition()) {
      check(Date.now() < deadline, message);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  const urls = (links: HTMLAnchorElement[]) => links.map((link) => link.pathname);
  check(urls(list()).join() === ordered.join(), "All tab did not list both services in order");
  const second = base + "chatgpt/shared~2.html";
  const loaded = new Promise<void>((resolve) => frame.addEventListener("load", () => resolve(), { once: true }));
  list().find((link) => link.pathname === second)!.click();
  await loaded;
  check(doc().querySelector(".prose")?.textContent?.includes("Middleneedle"), "List link opened the wrong copy");
  await waitFor(() => list().length === 10, "ChatGPT sidebar did not load");
  check(urls(list().filter((link) => link.getAttribute("aria-current") === "page")).join() === second,
    "Conversation sidebar marked the wrong copy current");

  doc().querySelector<HTMLButtonElement>("#search-open")!.click();
  const query = doc().querySelector<HTMLInputElement>("#search-query")!;
  const state = () => doc().querySelector<HTMLElement>("#search-status")!.dataset.state;
  async function searchFor(term: string, paths: string[]) {
    query.value = term;
    query.dispatchEvent(new Event("input", { bubbles: true }));
    await waitFor(() => state() === "complete", `Search for ${term} did not complete`);
    const results = urls([...doc().querySelectorAll<HTMLAnchorElement>("#search-results a")]);
    check(results.join() === paths.map((path) => base + path).join(), `Wrong search results for ${term}: ${results}`);
  }
  await waitFor(() => state() === "recent", "Search did not load");
  await searchFor("Identicalneedle", ["chatgpt/identical.html", "chatgpt/identical~2.html"]);
  await searchFor("Upperneedle", ["chatgpt/shared.html"]);
  await searchFor("Middleneedle", ["chatgpt/shared~2.html"]);
  await searchFor("Lowerneedle", ["chatgpt/shared~3.html"]);
  await searchFor("Middlecodex", ["codex/shared~2.html"]);
}

async function checkBrowsing(output: string, work: string, ordered: string[]) {
  const media: Record<string, string> = {
    ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".json": "application/json",
    ".wasm": "application/wasm",
  };
  for (const browser of await findBrowsers(search)) {
    let finish!: (value: string) => void;
    const report = new Promise<string>((resolve) => { finish = resolve; });
    const server = createServer(async (request, response) => {
      const url = request.url ?? "/";
      if (url === "/") {
        response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(`<!doctype html>
          <iframe src="${base}" width="1100" height="720"></iframe><script src="/test.js"></script>`);
      } else if (url === "/test.js") {
        response.writeHead(200, { "Content-Type": "text/javascript" }).end(`addEventListener("load", async () => {
          let result = "ok";
          try { await (${exerciseMultipleExports})(${JSON.stringify(base)}, ${JSON.stringify(ordered)}); }
          catch (error) { result = String(error); }
          await fetch("/result", { method: "POST", body: result });
        });`);
      } else if (url === "/result") {
        let result = "";
        for await (const chunk of request) result += chunk.toString();
        response.writeHead(204).end();
        finish(result);
      } else if (url.startsWith(base)) {
        const file = url.slice(base.length) || "index.html";
        try {
          const content = await readFile(join(output, file));
          response.writeHead(200, { "Content-Type": media[extname(file)] ?? "application/octet-stream" }).end(content);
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
      const result = await withBrowser(browser, join(work, browser.name), search.timeout,
        new AbortController().signal, ({ visit }) => visit(`http://127.0.0.1:${port}/`, report));
      assert.equal(result, "ok", browser.name);
    } finally {
      const closed = new Promise<void>((done) => server.close(() => done()));
      server.closeAllConnections();
      await closed;
    }
  }
}
