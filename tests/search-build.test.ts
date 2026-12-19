import assert from "node:assert/strict";
import { lstat, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import { search } from "../site.config.ts";
import { findBrowsers } from "../src/search/browsers.ts";
import type { SearchConfig } from "../src/search/browsers.ts";
import { createUnsplitIndex, splitIndex, writeSearchData } from "../src/search/build.ts";
import { searchIndexes } from "../src/search/engine.ts";
import { sameSearchGeneration } from "../src/search/manifest.ts";
import { collectSegmentations } from "../src/search/segmentation.ts";
import { searchManifestVersion } from "../src/search/types.ts";
import type { DisplayDocument, SearchDocument, SegmentedDocument } from "../src/search/types.ts";
import { createBuildFixture } from "./build-fixture.ts";

const disabled = { chrome: false, chromium: false, firefox: false, webkitgtk: false };
const config: SearchConfig = { browsers: disabled, timeout: 30_000, concurrency: 2, cache: true };
function writeBrowser(path: string, script: string) {
  return writeFile(path, `#!${process.execPath}
    (async () => {
      if (process.argv.includes("--version")) { console.log("Test Browser 1.0"); return; }
      ${script}
    })().catch((error) => { console.error(error); process.exitCode = 1; });
  `, { mode: 0o755 });
}

const browserRequests = `
  const url = process.argv.at(-1);
  const next = () => fetch(new URL("input", url));
  const post = (data) => fetch(new URL("result", url), {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data)
  });
  const documentsFor = (input) => input.map(({ id }) => ({
    id, title: [["browser", 1]], description: [], headings: [], body: [], code: []
  }));
`;
const respond = browserRequests + `
  while (true) {
    const response = await next();
    if (response.status === 204) break;
    const { batch, documents } = await response.json();
    if (!(await post({ batch, documents: documentsFor(documents) })).ok) break;
  }
`;
function searchArticle(id: string, body: string): SearchDocument {
  return { id, title: "Browser Search", description: "", headings: "", body, code: "" };
}

const cacheName = (id: string) => createHash("sha256").update(id).digest("hex") + ".json";

test("search generations are deterministic and track metadata and index changes", async (t) => {
  const { output } = await createBuildFixture(t);
  const articles: DisplayDocument[] = [{ id: "test", title: "Title", description: "", published: "", url: "/test.html" }];
  const documents: SegmentedDocument[] = [{
    id: "test", title: [["title", 1]], description: [], headings: [], body: [["word", 1]], code: [["code", 1]],
  }];
  const first = await writeSearchData(output, documents, articles);
  const { generation, ...legacy } = first;
  assert.equal(legacy.version, searchManifestVersion);
  assert.equal(generation, createHash("sha256").update(JSON.stringify(legacy)).digest("hex").slice(0, 16));
  assert.deepEqual(await writeSearchData(output, documents, articles), first);
  assert.ok(sameSearchGeneration(legacy, first));
  assert.ok(sameSearchGeneration(first, legacy));
  assert.ok(!sameSearchGeneration(legacy, { ...legacy, code: legacy.code.map((shard) => ({ ...shard, end: "z" })) }));

  articles[0].description = "New description";
  const changedMetadata = await writeSearchData(output, documents, articles);
  assert.ok(!sameSearchGeneration(first, changedMetadata));
  assert.ok(!sameSearchGeneration(legacy, changedMetadata));
  assert.deepEqual(changedMetadata.text, first.text);
  assert.deepEqual(changedMetadata.code, first.code);
  documents[0].body = [["new", 1]];
  const changedIndex = await writeSearchData(output, documents, articles);
  assert.ok(!sameSearchGeneration(changedMetadata, changedIndex));
  assert.equal(changedIndex.documents, changedMetadata.documents);
  assert.deepEqual(JSON.parse(await readFile(join(output, "manifest.json"), "utf8")), changedIndex);
});

test("browser configuration failures and invalid responses preserve published output", { timeout: 60_000 }, async (t) => {
  const { directory, chatgpt, writeChat, output, cache, configure, build } = await createBuildFixture(t);
  await mkdir(output);
  await Promise.all([
    writeChat("first", "DNS 設定"),
    writeChat("second", "Chrome C++ example.com"),
    writeFile(join(output, "existing.txt"), "previous output"),
  ]);
  const wrapper = join(directory, "browser");
  const detected = join(directory, "google-chrome");
  await symlink(process.execPath, detected);
  const attempts = [
    { browsers: disabled, error: /all search browsers are disabled/i },
    { browsers: { ...disabled, firefox: true }, path: directory, error: /Missing search browser requirements: firefox/ },
    { browsers: { ...disabled, chrome: true, chromium: true, firefox: join(directory, "missing-firefox") },
      path: directory, error: /requirements: chromium .*firefox .*missing-firefox/ },
    { browsers: { ...disabled, webkitgtk: detected }, path: directory, error: /Xvfb \(required by webkitgtk\)/ },
    { browsers: { ...disabled, chrome: join(directory, "missing") }, error: /missing or cannot be executed/ },
    { browsers: { ...disabled, chrome: wrapper }, script: "process.exit(42);", error: /exit code 42/ },
    { browsers: { ...disabled, chrome: wrapper }, script: "setInterval(() => {}, 1000);", error: /timed out after 1000 ms/i },
    { browsers: { ...disabled, chrome: wrapper }, script: browserRequests + `
      const { batch } = await (await next()).json();
      await post({ batch, documents: [] });
    `, error: /expected segmentation for 2 conversation/i },
    { browsers: { ...disabled, chrome: wrapper }, script: browserRequests + `
      const { batch, documents } = await (await next()).json();
      await post({ batch, documents: documentsFor(documents).map((document) => ({ ...document, title: [["browser", 500]] })) });
    `, error: /token counts exceed the input length/i },
    { browsers: { ...disabled, chrome: wrapper }, script: browserRequests + `
      const { batch, documents } = await (await next()).json();
      await post({ batch, documents: documentsFor(documents).reverse() });
    `, error: /invalid segmentation document for chatgpt\/first/i },
    { browsers: { ...disabled, chrome: wrapper }, script: browserRequests + `
      const { batch, documents } = await (await next()).json();
      const [first] = documentsFor(documents);
      await post({ batch, documents: [first, first] });
    `, error: /invalid segmentation document for chatgpt\/second/i },
    { browsers: { ...disabled, chrome: wrapper }, script: browserRequests + `
      const { batch, documents } = await (await next()).json();
      await post({ batch: batch + 1, documents: documentsFor(documents) });
    `, error: /invalid segmentation response for batch 1/i },
    { browsers: { ...disabled, chrome: wrapper }, script: browserRequests + `
      const { batch, documents } = await (await next()).json();
      const result = { batch, documents: documentsFor(documents) };
      await post(result);
      await post(result);
    `, error: /unexpected search batch result/i },
  ];
  for (const { browsers, path, script, error } of attempts) {
    if (script) await writeBrowser(wrapper, script);
    const timesOut = script?.startsWith("setInterval");
    await configure({ ...config, browsers, cache: false, timeout: timesOut ? 1000 : 5000 });
    const result = build([], path);
    assert.equal(result.status, 1, result.error?.message ?? result.stdout + result.stderr);
    assert.match(result.stderr, error);
    if (browsers !== disabled) assert.match(result.stderr, /In site.config.ts/);
    assert.deepEqual(await readdir(output), ["existing.txt"]);
    assert.equal(await readFile(join(output, "existing.txt"), "utf8"), "previous output");
    assert.deepEqual((await readdir(cache).catch((error) => {
      if (error.code === "ENOENT") return [];
      throw error;
    })).filter((name) => name !== "render"), []);
  }
});

test("search cache tracks articles and browser versions and refreshes on demand", { timeout: 120_000 }, async (t) => {
  const [first, second] = await findBrowsers(search);
  const { directory, chatgpt, writeChat, cache, configure, build: invoke } = await createBuildFixture(t);
  await Promise.all([
    writeChat("first", "DNS 設定"),
    writeChat("second", "Chrome C++ example.com"),
  ]);
  const wrapper = join(directory, "browser");
  function writeVersion(version: string) {
    // Keep the same executable path across a simulated browser update.
    return writeFile(wrapper, `#!${process.execPath}
      const args = process.argv.slice(2);
      if (args.includes("--version")) console.log("Test Browser ${version}");
      else process.execve(${JSON.stringify(first.executable)}, [${JSON.stringify(first.executable)}, ...args], process.env);
    `, { mode: 0o755 });
  }
  const browsers = { ...disabled, [first.name]: wrapper, ...(second && { [second.name]: second.executable }) };
  let includeSecond = false;
  const build = (cached: number, pending: number, secondCached = cached, secondPending = pending, args: string[] = []) => {
    const result = invoke(args);
    assert.equal(result.status, 0, result.error?.message ?? result.stdout + result.stderr);
    assert.match(result.stdout, new RegExp(`${first.name} \\(.*\\): ${cached} cached, ${pending} to segment`));
    if (second && includeSecond) {
      assert.match(result.stdout, new RegExp(`${second.name} \\(.*\\): ${secondCached} cached, ${secondPending} to segment`));
    } else if (second) {
      assert.ok(!result.stdout.includes(`Search segmentation ${second.name} (`));
    }
  };

  await writeVersion("1.0");
  await configure({ ...config, browsers: { ...disabled, [first.name]: wrapper } });
  build(0, 2);
  if (second) {
    await configure({ ...config, browsers, concurrency: 1 });
    includeSecond = true;
    build(2, 0, 0, 2);
  }
  build(2, 0);
  await writeChat("first", "Updated 日本語");
  build(1, 1);
  await writeVersion("2.0");
  build(0, 2, 2, 0);
  const firstCache = join(cache, "search", first.name);
  const [entry] = await readdir(firstCache);
  await writeFile(join(firstCache, entry), "{");
  build(1, 1, 2, 0);
  build(0, 2, 0, 2, ["--refresh-search-cache"]);
  build(2, 0);
  assert.ok((await readdir(firstCache)).every((file) => file.endsWith(".json")));
});

test("cache cleanup removes obsolete hashes from known browser directories only after publication", { timeout: 60_000 }, async (t) => {
  const fixture = await createBuildFixture(t);
  const { directory, chatgpt, writeChat, cache, output } = fixture;
  const wrapper = join(directory, "browser");
  const browserConfig = { ...config, browsers: { ...disabled, chrome: wrapper } };
  const searchCache = join(cache, "search");
  await fixture.configure(browserConfig);
  await Promise.all([
    writeBrowser(wrapper, respond),
    writeChat("keep", "keep"),
    writeChat("delete", "delete"),
    writeChat("old-name", "rename"),
  ]);
  let result = fixture.build();
  assert.equal(result.status, 0, result.stderr);

  const published = await readFile(join(output, "search/manifest.json"), "utf8");
  for (const name of ["chromium", "firefox", "webkitgtk", "unknown"]) {
    const browserCache = join(searchCache, name);
    await mkdir(browserCache);
    for (const id of ["keep", "delete", "old-name"]) await writeFile(join(browserCache, cacheName("chatgpt/" + id)), id);
  }
  const chrome = join(searchCache, "chrome");
  const target = join(directory, "unrelated-target");
  const link = join(chrome, cacheName("linked"));
  const subdirectory = join(chrome, cacheName("directory"));
  await Promise.all([
    writeFile(target, "target"),
    symlink(target, link),
    mkdir(subdirectory),
    writeFile(join(chrome, "notes.json"), "notes"),
    writeFile(join(chrome, cacheName("temporary") + ".tmp"), "temporary"),
    rm(join(chatgpt, "delete.json")),
    rm(join(chatgpt, "old-name.json")),
    writeChat("new-name", "rename"),
  ]);

  await writeBrowser(wrapper, "process.exit(42);");
  result = fixture.build();
  assert.equal(result.status, 1, result.error?.message ?? result.stdout + result.stderr);
  assert.match(result.stderr, /exit code 42/);
  assert.equal(await readFile(join(output, "search/manifest.json"), "utf8"), published);
  for (const name of ["chrome", "chromium", "firefox", "webkitgtk"]) {
    for (const id of ["delete", "old-name"]) assert.ok(await readFile(join(searchCache, name, cacheName("chatgpt/" + id)), "utf8"));
  }
  assert.doesNotMatch(result.stdout, /Search cache cleanup/);

  await writeBrowser(wrapper, respond);
  result = fixture.build();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /1 cached, 1 to segment/);
  assert.match(result.stdout, /deleted 8 obsolete file/);
  assert.deepEqual((await readdir(chrome)).sort(),
    [cacheName("chatgpt/keep"), cacheName("chatgpt/new-name"), cacheName("linked"), cacheName("directory"),
      "notes.json", cacheName("temporary") + ".tmp"].sort());
  assert.ok((await lstat(link)).isSymbolicLink());
  assert.ok((await lstat(subdirectory)).isDirectory());
  assert.equal(await readFile(target, "utf8"), "target");
  for (const name of ["chromium", "firefox", "webkitgtk"]) {
    assert.deepEqual(await readdir(join(searchCache, name)), [cacheName("chatgpt/keep")]);
    assert.equal(await readFile(join(searchCache, name, cacheName("chatgpt/keep")), "utf8"), "keep");
  }
  assert.equal((await readdir(join(searchCache, "unknown"))).length, 3);
});

test("disabling the search cache bypasses reads, writes and cleanup even during a forced refresh", { timeout: 60_000 }, async (t) => {
  const fixture = await createBuildFixture(t);
  const { directory, chatgpt, writeChat, cache } = fixture;
  const wrapper = join(directory, "browser");
  const searchCache = join(cache, "search");
  const chrome = join(searchCache, "chrome");
  const browserConfig = { ...config, browsers: { ...disabled, chrome: wrapper } };
  await Promise.all([
    writeBrowser(wrapper, respond),
    writeChat("keep", "keep"),
    writeChat("delete", "delete"),
  ]);

  function build(cached: number, pending: number, args: string[] = [], clean = false) {
    const result = fixture.build(args);
    assert.equal(result.status, 0, result.error?.message ?? result.stdout + result.stderr);
    assert.match(result.stdout, new RegExp(`${cached} cached, ${pending} to segment`));
    assert.equal(result.stdout.includes("Search cache cleanup"), clean);
  }

  await fixture.configure({ ...browserConfig, cache: false });
  build(0, 2);
  await assert.rejects(lstat(searchCache), { code: "ENOENT" });
  // A file at the directory path makes any attempted cache lookup fail with ENOTDIR.
  await writeFile(searchCache, "blocking cache access");
  build(0, 2, ["--refresh-search-cache"]);
  assert.equal(await readFile(searchCache, "utf8"), "blocking cache access");
  await rm(searchCache);

  await fixture.configure(browserConfig);
  build(0, 2, [], true);
  async function snapshot() {
    return Promise.all((await readdir(chrome)).sort().map(async (file) => {
      const path = join(chrome, file);
      const { ino, mtimeNs, ctimeNs } = await lstat(path, { bigint: true });
      return { file, ino, mtimeNs, ctimeNs, contents: await readFile(path, "utf8") };
    }));
  }
  const before = await snapshot();
  assert.equal(before.length, 2);

  await fixture.configure({ ...browserConfig, cache: false });
  build(0, 2);
  build(0, 2);
  await rm(join(chatgpt, "delete.json"));
  build(0, 1);
  build(0, 1, ["--refresh-search-cache"]);
  assert.deepEqual(await snapshot(), before);

  await fixture.configure(browserConfig);
  build(1, 0, [], true);
  assert.deepEqual(await snapshot(), before.filter(({ file }) => file === cacheName("chatgpt/keep")));
});

test("batch transfers count UTF-8 JSON bytes and isolate oversized articles", { timeout: 30_000 }, async (t) => {
  const { directory, cache, work } = await createBuildFixture(t);
  const wrapper = join(directory, "browser");
  const log = join(directory, "batches.jsonl");
  const target = 1024 * 1024;
  const first = searchArticle("first", '日本語 "\\');
  const second = searchArticle("second", "small");
  const slack = target - Buffer.byteLength(JSON.stringify({ batch: 1, documents: [first, second] }));
  first.body += "日".repeat(Math.floor(slack / 3)) + " ".repeat(slack % 3);
  const documents = [first, second, searchArticle("third", "日".repeat(175_000)),
    searchArticle("fourth", "本".repeat(175_000)), searchArticle("oversized", "語".repeat(350_000)),
    searchArticle("last", "finish")];
  const browserConfig = { ...config, browsers: { ...disabled, chrome: wrapper }, cache: false };
  const options = { cacheDirectory: join(cache, "search"), workDirectory: work };
  const observe = (haltAt: number) => browserRequests + `
    const haltAt = ${haltAt};
    const { appendFile } = await import("node:fs/promises");
    while (true) {
      const response = await next();
      if (response.status === 204) break;
      const json = await response.text();
      const { batch, documents } = JSON.parse(json);
      await appendFile(${JSON.stringify(log)}, JSON.stringify({
        pid: process.pid, batch, ids: documents.map(({ id }) => id), bytes: Buffer.byteLength(json)
      }) + "\\n");
      if (batch === haltAt) await new Promise(() => setInterval(() => {}, 500));
      if (!(await post({ batch, documents: documentsFor(documents) })).ok) break;
    }
  `;
  await writeBrowser(wrapper, observe(0));
  const [segmented] = await collectSegmentations(documents, browserConfig, options);
  assert.deepEqual(segmented.map(({ id }) => id), documents.map(({ id }) => id));
  const batches: { pid: number; batch: number; ids: string[]; bytes: number }[] =
    (await readFile(log, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(new Set(batches.map(({ pid }) => pid)).size, 1);
  assert.deepEqual(batches.map(({ batch }) => batch), [1, 2, 3, 4, 5]);
  assert.deepEqual(batches.map(({ ids }) => ids), [["first", "second"], ["third"], ["fourth"], ["oversized"], ["last"]]);
  assert.equal(batches[0].bytes, target);
  assert.ok(batches[1].bytes + batches[2].bytes > target);
  assert.ok(batches[3].bytes > target);
  assert.ok(batches.filter(({ batch }) => batch !== 4).every(({ bytes }) => bytes <= target));

  await writeBrowser(wrapper, observe(2));
  await assert.rejects(
    collectSegmentations(documents, { ...browserConfig, cache: true, timeout: 1_000 }, options),
    /timed out after 1000 ms/i,
  );
  const cached = await readdir(join(options.cacheDirectory, "chrome"));
  assert.deepEqual(cached.sort(), ["first", "second"].map(cacheName).sort());
});

test("batched browser segmentation preserves index serialization and search results", { timeout: 60_000 }, async (t) => {
  const [browser] = await findBrowsers(search);
  const { cache, work } = await createBuildFixture(t);
  const browserConfig = { ...config, browsers: { ...disabled, [browser.name]: browser.executable }, cache: false };
  const options = { cacheDirectory: cache, workDirectory: work };
  const compact = [
    { ...searchArticle("alpha", "日本語 DNS"), code: "wsl --import alpha" },
    { ...searchArticle("beta", "C++ Linux"), code: "systemd-resolved" },
    searchArticle("gamma", "DNS Linux DNS"),
  ];
  const expanded = compact.map((document) => ({
    ...document, body: document.body + "\u3000".repeat(200_000),
  }));
  // The added whitespace crosses a batch boundary and cannot produce search tokens.
  const [single] = await collectSegmentations(compact, browserConfig, options);
  const [batched] = await collectSegmentations(expanded, browserConfig, options);
  assert.deepEqual(batched, single);

  const index = (entries: typeof single) => ({
    text: createUnsplitIndex(entries, "text"),
    code: createUnsplitIndex(entries, "code"),
  });
  const singleIndex = index(single);
  const batchedIndex = index(batched);
  for (const kind of ["text", "code"] as const) {
    assert.deepEqual(batchedIndex[kind].toJSON(), singleIndex[kind].toJSON());
    assert.deepEqual(splitIndex(batched, kind), splitIndex(single, kind));
  }
  for (const [terms, includeCode] of [[["dns"], false], [["linux"], false], [["import"], true]] as const) {
    const getHits = ({ text, code }: typeof singleIndex) =>
      searchIndexes([...terms], includeCode, async () => includeCode ? [text, code] : [text]);
    const expected = await getHits(singleIndex);
    assert.ok(expected.length > 0);
    assert.deepEqual(await getHits(batchedIndex), expected);
  }
});
