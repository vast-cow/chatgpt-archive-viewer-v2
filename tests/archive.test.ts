import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFile, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { search, siteBase } from "../site.config.ts";
import { parseMarkdown, renderMarkdown, titleText, walk } from "../src/markdown/markdown.ts";
import { createRenderers } from "../src/markdown/renderers.ts";
import { combineSegmentations, createUnsplitIndex, splitIndex } from "../src/search/build.ts";
import { restoreIndex, searchIndexes, searchShards } from "../src/search/engine.ts";
import { collectSegmentations } from "../src/search/segmentation.ts";
import type { DisplayDocument, SearchManifest, SegmentedDocument } from "../src/search/types.ts";
import { listPath, pageSize, publicPath } from "../src/templates/pages.ts";
import { findTitleMatches, orderSearchResults } from "../src/client/search-results.ts";
import { checkBrowserSearch } from "./browser-search.ts";
import { createBuildFixture } from "./build-fixture.ts";
import { conversationPath, renderConversation } from "../src/build/conversation.ts";
import { restoreChatGPT } from "../src/archive/chatgpt.ts";
import type { Attachments } from "../src/archive/attachments.ts";

function searchDocument(id: string, fields: Partial<SegmentedDocument>): SegmentedDocument {
  return { id, title: [], headings: [], description: [], body: [], code: [], ...fields };
}

const sample = (body: string) => ({ id: "message-test", filename: "sample", body });
const noAttachments: Attachments = { resolve: (_pointer, name) => ({ name: name ?? "File" }), forMessage: () => [] };

test("Markdown recognizes math, headings, GFM, notes and alerts in their proper contexts", async () => {
  const article = parseMarkdown(sample(String.raw`
## A title
### A title

> [!TIP]
> **Read** this.

:::note warn
A [link](https://example.com/).
:::

First reference[^note] and another[^note].

[^note]: Footnote text.

| Formula | Note |
| --- | --- |
| \(x^2\) | \[y^2\] |

\[
k
=
m
\]

$$z^2$$

` + [
    "", "`\\(raw\\)`", "`$$()`", "\\(https://example.com/\\)", "[\\(link\\)](https://example.com/)",
    "$single$",
    '<script>alert("raw")</script>', "",
    "[bad link](javascript:alert)", "",
    "```javascript", "const codeMarker = $$();", "```",
    "```mermaid", "flowchart TD", 'A["First<br/>日本語"] --> B', "```",
    "```mermaid", "flowchart TD", "A --> B", "```",
  ].join("\n")));
  const math = [...walk(article.tree)].filter((node) => node.type === "blogMath");
  assert.deepEqual(math.map((node) => node.display), [false, true, true, true]);
  assert.match(article.search.headings, /A title\nA title/);
  assert.equal(titleText("Using `date`").html, "Using <code>date</code>");
  assert.match(article.search.body, /single/);
  assert.doesNotMatch(article.search.body, /x\^2|z\^2|codeMarker/);
  assert.match(article.search.code, /codeMarker/);
  assert.doesNotMatch(article.search.code, /flowchart/);
  const cache = await mkdtemp(join(tmpdir(), "blog-render-test-"));
  const renderers = await createRenderers(cache, "test");
  try {
    const diagnostics: string[] = [];
    const body = await renderMarkdown(article, renderers, (warning) => diagnostics.push(warning));
    const { html, hasMath } = body;
    assert.deepEqual(diagnostics, []);
    assert.ok(hasMath);
    assert.equal((html.match(/jax="CHTML"/g) ?? []).length, math.length);
    assert.doesNotMatch(html, /jax="SVG"/);
    assert.match(html, /callout-tip/);
    assert.match(html, /callout-warning/);
    assert.match(html, /<td><span class="math math-inline"/);
    assert.ok(/(?:&lt;|&#x3C;)script>/.test(html));
    assert.doesNotMatch(html, /href="javascript:/);
    assert.match(html, /class="shiki/);
    assert.match(html, /日本語/);
    assert.match(html, /<tspan/);
    assert.match(html, /<h2[^>]*data-i18n="footnotes"[^>]*>Footnotes<\/h2>/);
    for (const reference of ["1", "1-2"]) {
      assert.ok(html.includes(`aria-label="Back to reference ${reference}"`));
      assert.ok(html.includes(`data-i18n-aria="footnoteBack" data-i18n-reference="${reference}"`));
    }
    const diagramIds = Array.from(html.matchAll(/\sid="(message-test-diagram-[^"]+)"/g), (match) => match[1]);
    assert.ok(diagramIds.length >= 2);
    assert.equal(new Set(diagramIds).size, diagramIds.length);
  } finally {
    renderers.dispose();
    await rm(cache, { recursive: true, force: true });
  }
});

test("math assets cover every conversation across builds and disappear when all conversions fail", { timeout: 90_000 }, async (t) => {
  const { build, directory, chatgpt, output, writeChat } = await createBuildFixture(t);
  await Promise.all([
    appendFile(join(directory, "site.config.ts"), '\nsite.basePath = "/archive/nested/";\n'),
    writeChat("first", String.raw`\(\frac{x}{y}\) and \(\frac{x}{y}\)

\[\frac{x}{y}\]`),
    writeChat("second", String.raw`$$\sqrt{z}$$`),
    writeChat("invalid", String.raw`\(\frac{<&\)`),
    writeChat("plain", String.raw`Regular text.

[^unused]: \(x^2\)`),
  ]);
  const published = (file: string) => readFile(join(output, file), "utf8");
  const assets = join(output, "assets");
  let previousCss: string | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = build();
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stderr, /^\/archive\/nested\/chatgpt\/invalid\.html#message-user:1: Missing close brace\s*$/);
    const css = await published("assets/mathjax.css");
    assert.match(css, /mjx-mfrac\s*\{/);
    assert.match(css, /mjx-msqrt\s*\{/);
    if (previousCss !== undefined) assert.equal(css, previousCss);
    previousCss = css;
    const fonts = await readdir(join(assets, "fonts"));
    assert.equal(fonts.length, 105);
    const fontUrls = [...css.matchAll(/url\(([^)]+)\)/g)].map((match) => match[1]);
    assert.ok(fontUrls.length > 0);
    for (const url of fontUrls) {
      assert.match(url, /^"\.\/fonts\/[\w-]+\.woff2"$/);
      assert.ok(fonts.includes(url.slice('"./fonts/'.length, -1)));
    }
    const first = await published("chatgpt/first.html");
    const second = await published("chatgpt/second.html");
    for (const html of [first, second]) {
      assert.match(html, /<link rel="stylesheet" href="\/archive\/nested\/assets\/mathjax\.css">/);
      assert.doesNotMatch(html, /<svg|<script[^>]+src="[^"]*mathjax/i);
    }
    assert.equal((first.match(/jax="CHTML"[^>]*>/g) ?? []).length, 3);
    assert.equal((first.match(/jax="CHTML"[^>]*display="true"/g) ?? []).length, 1);
    assert.match(second, /jax="CHTML"[^>]*display="true"/);
    const invalid = await published("chatgpt/invalid.html");
    assert.match(invalid, /<code>\\frac\{&lt;&amp;<\/code>/);
    assert.doesNotMatch(invalid, /<mjx-/);
    for (const file of ["chatgpt/invalid.html", "chatgpt/plain.html", "index.html", "404.html"]) {
      assert.doesNotMatch(await published(file), /mathjax\.css/);
    }
  }
  await Promise.all([rm(join(chatgpt, "first.json")), rm(join(chatgpt, "second.json"))]);
  const result = build();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stderr, /^\/archive\/nested\/chatgpt\/invalid\.html#message-user:1: Missing close brace\s*$/);
  assert.ok(!(await readdir(assets)).some((file) => file === "mathjax.css" || file === "fonts"));
});

test("both index layouts retain the union of four batches and maximum counts per conversation and field", () => {
  const documents = combineSegmentations([
    [searchDocument("a", { title: [["alpha", 2]], body: [["alpha", 1]] })],
    [searchDocument("a", { title: [["alpha", 1], ["beta", 3]] })],
    [searchDocument("a", { title: [["gamma", 1]], body: [["alpha", 4]] })],
    [searchDocument("a", { title: [["delta", 1], ["beta", 2]] })],
  ]);
  const unsplit = createUnsplitIndex(documents, "text").toJSON();
  const split = splitIndex(documents, "text", 200).map(({ json }) => restoreIndex("text", json).toJSON());
  assert.ok(split.length > 1);
  for (const indexes of [[unsplit], split]) {
    const postings = new Map(indexes.flatMap(({ index }) => index));
    assert.deepEqual(postings.get("alpha"), { 0: { 0: 2 }, 3: { 0: 4 } });
    assert.deepEqual(postings.get("beta"), { 0: { 0: 3 } });
    assert.deepEqual(postings.get("gamma"), { 0: { 0: 1 } });
    assert.deepEqual(postings.get("delta"), { 0: { 0: 1 } });
  }
});

test("split search preserves ranking, cross-index AND, and code opt-in", async () => {
  const documents = [
    searchDocument("a", { title: [["wsl", 1]], body: [["dns", 1], ["systemd", 1], ["resolved", 1]], code: [["import", 1]] }),
    searchDocument("b", { title: [["wsl2", 1]], body: [["dns", 1], ["構築", 1]] }),
    searchDocument("c", { headings: [["wsl", 1]], body: [["c", 1], ["日本語", 1]] }),
    searchDocument("d", { title: [["dns", 1]], body: [["dns", 1], ["構成", 1]], code: [["import", 1]] }),
  ];
  const text = splitIndex(documents, "text", 180);
  const code = splitIndex(documents, "code", 180);
  assert.ok(text.length > 1);
  const manifest: SearchManifest = { version: 1, documents: "", text: text.map(({ shard }) => shard), code: code.map(({ shard }) => shard) };
  const index = new Map([...text, ...code].map(({ shard, json }) => [shard.file, json]));
  const loaded: string[] = [];
  const withShards = (terms: string[], includeCode: boolean) =>
    searchShards(manifest, async (kind, shard) => {
      loaded.push(kind);
      return restoreIndex(kind, index.get(shard.file)!);
    }, terms, includeCode);

  assert.deepEqual(await withShards(["wsl", "import"], false), []);
  assert.ok(!loaded.includes("code"));
  assert.deepEqual(await withShards(["wsl", "import"], true), [{ id: "a", score: 21 }]);
  assert.ok(loaded.includes("code"));
  assert.deepEqual(new Map((await withShards(["dns", "構"], false)).map(({ id, score }) => [id, score])),
    new Map([["b", 3], ["d", 21]]));
  const unsplitText = createUnsplitIndex(documents, "text");
  const unsplitCode = createUnsplitIndex(documents, "code");
  for (const terms of [["dns"], ["dns", "構築"], ["c"], ["dns", "import"], ["systemd"], ["systemd", "resolved"], ["ws"]]) {
    for (const includeCode of [true, false]) {
      const actual = await withShards(terms, includeCode);
      const expected = await searchIndexes(terms, includeCode, async (_, __, useCode) =>
        useCode ? [unsplitText, unsplitCode] : [unsplitText]);
      const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
      assert.deepEqual(actual.sort(byId), expected.sort(byId), terms.join(" "));
    }
  }
});

test("malformed code fences report mismatched and unclosed delimiters", () => {
  const warnings: string[] = [];
  parseMarkdown(sample(["```bash", "echo example", "~~~"].join("\n")), (warning) => warnings.push(warning));
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /mismatched closing code fence/);
  assert.match(warnings[1], /unclosed code fence/);
  warnings.length = 0;
  parseMarkdown(sample(["Opening", "", "~~~bash", "echo example", "~~~"].join("\r")),
    (warning) => warnings.push(warning));
  assert.deepEqual(warnings, []);
});

test("the fixture conversations build with stable sources, static math and equivalent browser search rankings", { timeout: 150_000 }, async (t) => {
  const { chatgpt: input, output, work: workDirectory, build } = await createBuildFixture(t, true);
  const filenames = (await readdir(input)).sort();
  const raw = (await Promise.all(filenames.map(async (filename) =>
    JSON.parse(await readFile(join(input, filename), "utf8"))))).flat();
  const conversations = raw.map((record) => restoreChatGPT(record, noAttachments));
  conversations.sort((a, b) => b.updated!.localeCompare(a.updated!));
  assert.ok(conversations.length > pageSize, "The fixture must exercise pagination");
  const base = siteBase();
  const pages = Math.ceil(conversations.length / pageSize);
  const urls = conversations.map((doc) => publicPath(base, conversationPath(doc)));
  const hash = async (filename: string) =>
    createHash("sha256").update(await readFile(join(input, filename))).digest("hex");
  const before = await Promise.all(filenames.map(hash));
  const result = build();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.stderr, "");
  const files = await readdir(output);
  assert.deepEqual(files.filter((file) => file.endsWith(".html")).sort(), ["404.html", "index.html"]);
  assert.equal((await readdir(join(output, "chatgpt"))).length, conversations.length);
  assert.deepEqual(await Promise.all(filenames.map(hash)), before);
  const listedUrls = [];
  for (let page = 1; page <= pages; page++) {
    const html = await readFile(join(output, listPath("all", page).slice(1) || "index.html"), "utf8");
    assert.doesNotMatch(html, /mathjax\.css/);
    listedUrls.push(...Array.from(html.matchAll(/class="conversation-entry"><a href="([^"]+)"/g), (match) => match[1]));
  }
  assert.deepEqual(listedUrls, urls);
  const featuredUrl = urls[conversations.findIndex(({ id }) => id === "Linux DNS #+ 日本語")];
  const featured = await readFile(join(output, featuredUrl), "utf8");
  assert.match(featured, /class="math math-display"><mjx-container[^>]+jax="CHTML"/);
  assert.match(featured, /class="math math-inline"><mjx-container[^>]+jax="CHTML"/);
  assert.match(featured, /<svg[^>]+data-mermaid-version/);
  assert.match(featured, /class="shiki/);
  assert.ok(!files.includes("feed.xml") && !files.includes("sitemap.xml"));

  const manifest: SearchManifest = JSON.parse(await readFile(join(output, "search/manifest.json"), "utf8"));
  const display: DisplayDocument[] = JSON.parse(await readFile(join(output, "search", manifest.documents), "utf8"));
  assert.deepEqual(display.map(({ id, url }) => ({ id, url })), conversations.map(({ id }, index) =>
    ({ id: "chatgpt/" + id, url: urls[index] })));
  const renderers = await createRenderers(join(workDirectory, "render"), "test");
  const searchDocs = [];
  try {
    for (const conversation of conversations) {
      const rendered = await renderConversation(conversation, base, renderers, async ({ name }) => ({ name }), () => {});
      searchDocs.push(rendered.search);
    }
  } finally {
    renderers.dispose();
  }
  const assets = await readdir(join(output, "assets"));
  assert.ok(!assets.some((file) => /icu|\.wasm$/i.test(file)));
  const shards = new Map();
  for (const kind of ["text", "code"] as const) {
    for (const [i, shard] of manifest[kind].entries()) {
      assert.equal(shard.end, manifest[kind][i + 1]?.start ?? null);
      assert.match(shard.file, new RegExp(`^${kind}-[a-f0-9]{16}\\.json$`));
      const json = await readFile(join(output, "search", shard.file), "utf8");
      assert.equal(shard.size, gzipSync(json).length);
      assert.ok(shard.size <= 64 * 1024);
      shards.set(shard.file, restoreIndex(kind, json));
    }
  }
  const mixed = "ＤＮＳ Ｌｉｎｕｘ C++ .gitignore /etc/hosts --import example.com 1,234.5 日本語 ÉCOLE Σ ++ もも";
  const sample = { id: "segmentation-example", title: mixed, description: "", headings: "", body: "", code: "" };
  const batches = await collectSegmentations([...searchDocs, sample], { ...search, cache: false }, {
    cacheDirectory: join(workDirectory, "cache"), workDirectory,
  });
  const combined = combineSegmentations(batches.map((batch) => batch.slice(0, -1)));
  const unsplit = { text: createUnsplitIndex(combined, "text"), code: createUnsplitIndex(combined, "code") };
  const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
  for (const [index, browser] of (await checkBrowserSearch(search, base, output, workDirectory, mixed)).entries()) {
    assert.deepEqual(batches[index].at(-1)?.title, browser.sample, browser.name);
    const dnsOrders = browser.searches.filter(({ query }) => query === "DNS");
    assert.equal(new Set(dnsOrders.map(({ urls }) => JSON.stringify(urls))).size, 3, browser.name);
    for (const { query, terms, includeCode, order, urls: observed } of browser.searches) {
      const actual = await searchShards(manifest, async (_, shard) => shards.get(shard.file), terms, includeCode);
      const expected = await searchIndexes(terms, includeCode, async (_, __, useCode) =>
        useCode ? [unsplit.text, unsplit.code] : [unsplit.text]);
      assert.deepEqual(actual.sort(byId), expected.sort(byId), `${browser.name}: ${query}`);
      const titles = findTitleMatches(display, query);
      const expectedUrls = orderSearchResults(display, titles, expected, order).map(({ url }) => url);
      assert.deepEqual(observed, expectedUrls, `${browser.name}: ${query}, ${order}`);
    }
    for (const { mode, query, titles, recovered } of browser.recovery) {
      const titleMatches = findTitleMatches(display, query);
      assert.deepEqual(titles, titleMatches.map(({ url }) => url), `${browser.name}: ${mode} title matches`);
      const hits = await searchShards(manifest, async (_, shard) => shards.get(shard.file), ["dns"], false);
      assert.deepEqual(recovered, orderSearchResults(display, titleMatches, hits, "title-first").map(({ url }) => url),
        `${browser.name}: ${mode} recovery`);
    }
    assert.deepEqual(browser.fallback.urls, findTitleMatches(display, browser.fallback.query).map(({ url }) => url));
    assert.ok(!browser.fallback.loadedFullText, browser.name);
  }
});

test("archive restore preserves saved endpoints, filters private nodes, and refuses cyclic trees", () => {
  const message = (role: string, text: string, content_type = "text", hidden = false) => ({
    author: { role }, content: { content_type, parts: [text] }, metadata: { is_visually_hidden_from_conversation: hidden },
  });
  const raw = {
    id: "branch", title: "A branch", current_node: "private",
    mapping: {
      root: { parent: null },
      question: { parent: "root", message: message("user", "First question") },
      edit: { parent: "root", message: message("user", "Edited question") },
      answer: { parent: "edit", message: message("assistant", "Saved answer") },
      private: { parent: "answer", message: message("assistant", "PRIVATE", "thoughts") },
      recap: { parent: "private", message: message("assistant", "RECAP", "reasoning_recap") },
      hidden: { parent: "recap", message: message("assistant", "HIDDEN", "text", true) },
      future: { parent: "hidden", message: message("user", "Follow-up after export endpoint") },
      alternate: { parent: "question", message: message("assistant", "Alternate answer") },
    },
  };
  const conversation = restoreChatGPT(raw, noAttachments);
  assert.deepEqual(conversation.selected, ["edit", "answer"]);
  assert.deepEqual(conversation.alternatives, ["alternate", "future"]);
  assert.equal(conversation.messages.find(({ id }) => id === "future")?.parent, "answer");
  assert.doesNotMatch(JSON.stringify(conversation), /PRIVATE|RECAP|HIDDEN/);
  assert.throws(() => restoreChatGPT({
    ...raw, mapping: { ...raw.mapping, root: { parent: "future" } },
  }, noAttachments), /Cyclic ChatGPT mapping/);
});
