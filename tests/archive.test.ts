import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFile, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import { search, siteBase } from "../site.config.ts";
import { parseMarkdown, renderMarkdown, titleText, walk } from "../src/markdown/markdown.ts";
import { fillMath, mathInsertions, mathMarker } from "../src/markdown/math-fragments.ts";
import type { MathRequest } from "../src/markdown/math-fragments.ts";
import { createMathRenderer } from "../src/markdown/math.ts";
import { createRenderers } from "../src/markdown/renderers.ts";
import { combineSegmentations, createUnsplitIndex, splitIndex } from "../src/search/build.ts";
import { collectPostings, collectShardPostings, intersectPostings, restoreIndex } from "../src/search/engine.ts";
import { collectSegmentations } from "../src/search/segmentation.ts";
import { searchKinds } from "../src/search/types.ts";
import type { ConversationDetails, SearchManifest, SegmentedDocument } from "../src/search/types.ts";
import { listRange, pageSize } from "../src/archive/list.ts";
import type { ListDocument } from "../src/archive/list.ts";
import { archiveUrl } from "../src/archive/route.ts";
import { rankSearchResults } from "../src/client/search-results.ts";
import { checkBrowserSearch } from "./browser-search.ts";
import { createBuildFixture, readBody, readGzip } from "./build-fixture.ts";
import { conversationPageId, renderConversation } from "../src/build/conversation.ts";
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
    const requests: MathRequest[] = [];
    const content = await renderMarkdown(article, renderers, (warning) => diagnostics.push(warning), (request) =>
      mathMarker(requests.push({ ...request, warningIndex: diagnostics.length }) - 1));
    const { html, hasMath, warnings } = await fillMath(
      content, requests, mathInsertions(content), diagnostics, createMathRenderer().convert,
    );
    assert.deepEqual(warnings, []);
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
  const { build, cache, directory, chatgpt, output, writeChat } = await createBuildFixture(t);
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
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt === 2) await writeFile(join(cache, "render/math.jsonl"), "corrupt\n");
    const result = build();
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, attempt === 0 ? /0 hits, 4 regenerated/ : /4 hits, 0 regenerated/);
    assert.equal(result.stdout.includes("Reused MathJax cache."), attempt === 1);
    assert.match(result.stderr, /^\/archive\/nested\/#\?c=chatgpt\/invalid&anchor=message-user:1: Missing close brace\s*$/);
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
    const first = await readBody(output, "chatgpt/first");
    const second = await readBody(output, "chatgpt/second");
    for (const { html, hasMath } of [first, second]) {
      assert.equal(hasMath, true);
      assert.doesNotMatch(html, /<svg|<script[^>]+src="[^"]*mathjax/i);
    }
    assert.equal((first.html.match(/jax="CHTML"[^>]*>/g) ?? []).length, 3);
    assert.equal((first.html.match(/jax="CHTML"[^>]*display="true"/g) ?? []).length, 1);
    assert.match(second.html, /jax="CHTML"[^>]*display="true"/);
    const { html: invalid, hasMath } = await readBody(output, "chatgpt/invalid");
    assert.equal(hasMath, false);
    assert.match(invalid, /<code>\\frac\{&lt;&amp;<\/code>/);
    assert.doesNotMatch(invalid, /<mjx-/);
    assert.equal((await readBody(output, "chatgpt/plain")).hasMath, false);
    assert.doesNotMatch(await published("index.html"), /mathjax\.css/);
  }
  await writeChat("second", String.raw`$$\sum_{i=1}^n i$$`);
  const changed = build();
  assert.equal(changed.status, 0, changed.stdout + changed.stderr);
  assert.match(changed.stdout, /3 hits, 1 regenerated/);
  assert.doesNotMatch(changed.stdout, /Reused MathJax cache/);
  const changedCss = await published("assets/mathjax.css");
  assert.match(changedCss, /mjx-mfrac\s*\{/);
  assert.doesNotMatch(changedCss, /mjx-msqrt\s*\{/);
  await Promise.all([rm(join(chatgpt, "first.json")), rm(join(chatgpt, "second.json"))]);
  const result = build();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stderr, /^\/archive\/nested\/#\?c=chatgpt\/invalid&anchor=message-user:1: Missing close brace\s*$/);
  assert.ok(!(await readdir(assets)).some((file) => file === "mathjax.css" || file === "fonts"));
});

test("both index layouts retain the union of four batches and maximum counts per conversation and field", () => {
  const documents = combineSegmentations([
    [searchDocument("a", { title: [["alpha", 2]], body: [["alpha", 1]] })],
    [searchDocument("a", { title: [["alpha", 1], ["beta", 3]] })],
    [searchDocument("a", { title: [["gamma", 1]], body: [["alpha", 4]] })],
    [searchDocument("a", { title: [["delta", 1], ["beta", 2]] })],
  ]);
  for (const kind of ["title", "text"] as const) {
    const unsplit = createUnsplitIndex(documents, kind).toJSON();
    const split = splitIndex(documents, kind, 200).map(({ compressed }) =>
      restoreIndex<string>(kind, gunzipSync(compressed.gzip).toString("utf8")).toJSON());
    for (const indexes of [[unsplit], split]) {
      const postings = new Map(indexes.flatMap(({ index }) => index));
      if (kind === "title") {
        assert.deepEqual(postings.get("alpha"), { 0: { 0: 2 } });
        assert.deepEqual(postings.get("beta"), { 0: { 0: 3 } });
        assert.deepEqual(postings.get("gamma"), { 0: { 0: 1 } });
      } else {
        assert.deepEqual(postings.get("alpha"), { 2: { 0: 4 } });
      }
    }
  }
});

test("split search preserves ranking, cross-index AND, and code opt-in", async () => {
  const documents = [
    searchDocument("a", { title: [["wsl", 1]], body: [["dns", 1], ["systemd", 1], ["resolved", 1]], code: [["import", 1]] }),
    searchDocument("b", { title: [["wsl2", 1]], body: [["dns", 1], ["構築", 1]] }),
    searchDocument("c", { headings: [["wsl", 1]], body: [["c", 1], ["日本語", 1]] }),
    searchDocument("d", { title: [["dns", 1]], body: [["dns", 1], ["構成", 1]], code: [["import", 1]] }),
  ];
  const title = splitIndex(documents, "title", 180);
  const text = splitIndex(documents, "text", 180);
  const code = splitIndex(documents, "code", 180);
  assert.ok(text.length > 1);
  const shards = {
    title: title.map(({ shard }) => shard), text: text.map(({ shard }) => shard), code: code.map(({ shard }) => shard),
  };
  const index = new Map([...title, ...text, ...code].map(({ shard, compressed }) =>
    [shard.file, gunzipSync(compressed.gzip).toString("utf8")]));
  const loaded: string[] = [];
  const withShards = async (terms: string[], includeCode: boolean) =>
    intersectPostings(await collectShardPostings(shards, async (kind, shard) => {
      loaded.push(kind);
      return restoreIndex<string>(kind, index.get(shard.file)!);
    }, terms, includeCode ? searchKinds : ["title", "text"]));

  assert.deepEqual(await withShards(["wsl", "dns"], false), [{ id: "a", score: 22 }]);
  assert.deepEqual(await withShards(["wsl", "import"], false), []);
  assert.ok(!loaded.includes("code"));
  assert.deepEqual(await withShards(["wsl", "dns", "imp"], true), [{ id: "a", score: 22.5 }]);
  assert.ok(loaded.includes("code"));
  assert.deepEqual(new Map((await withShards(["dns", "構"], false)).map(({ id, score }) => [id, score])),
    new Map([["b", 3], ["d", 21]]));
  const unsplit = searchKinds.map((kind) => createUnsplitIndex(documents, kind));
  for (const terms of [["dns"], ["dns", "構築"], ["c"], ["dns", "import"], ["systemd"], ["systemd", "resolved"], ["ws"]]) {
    for (const includeCode of [true, false]) {
      const actual = await withShards(terms, includeCode);
      const expected = intersectPostings(await collectPostings(terms, async () => includeCode ? unsplit : unsplit.slice(0, 2)));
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

test("the fixture conversations build with stable sources, static math and equivalent browser search rankings", { timeout: 180_000 }, async (t) => {
  const { chatgpt: input, output, work: workDirectory, build } = await createBuildFixture(t, true);
  const filenames = (await readdir(input)).sort();
  const raw = (await Promise.all(filenames.map(async (filename) =>
    JSON.parse(await readFile(join(input, filename), "utf8"))))).flat();
  const conversations = raw.map((record) => restoreChatGPT(record, noAttachments));
  conversations.sort((a, b) => b.updated!.localeCompare(a.updated!));
  assert.ok(conversations.length > pageSize, "The fixture must exercise pagination");
  const base = siteBase();
  const pages = Math.ceil(conversations.length / pageSize);
  const urls = conversations.map((doc) => archiveUrl(base.pathname, { conversation: conversationPageId(doc) }));
  const hash = async (filename: string) =>
    createHash("sha256").update(await readFile(join(input, filename))).digest("hex");
  const before = await Promise.all(filenames.map(hash));
  const result = build();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.stderr, "");
  assert.match(result.stdout, /Output JSON: [\d.]+ MiB before compression · [\d.]+ MiB gzip · [\d.]+% reduction\./);
  const files = await readdir(output);
  const outputFiles = await readdir(output, { recursive: true });
  // Conversation routes use the SPA shell. The only other HTML documents
  // are the dedicated sandbox entry points for media and widgets.
  assert.deepEqual(outputFiles.filter((file) => file.endsWith(".html")).sort(), ["index.html", "media.html", "widget.html"]);
  assert.ok(outputFiles.every((file) => !file.endsWith(".json")));
  for (const [directory, count, filename] of [
    ["bodies", conversations.length, /^([a-f0-9]{64})\.json\.gz$/],
    ["body-map", 256, /^[a-f0-9]{2}-([a-f0-9]{64})\.json\.gz$/],
  ] as const) {
    const names = await readdir(join(output, directory));
    assert.equal(names.length, count);
    for (const name of names) {
      const json = await readGzip(join(output, directory, name));
      assert.equal(filename.exec(name)?.[1], createHash("sha256").update(json).digest("hex"), name);
    }
  }
  assert.deepEqual(await Promise.all(filenames.map(hash)), before);
  const featuredId = conversationPageId(conversations.find(({ id }) => id === "Linux DNS #+ 日本語")!);
  const { html: featured } = await readBody(output, featuredId);
  assert.match(featured, /class="math math-display"><mjx-container[^>]+jax="CHTML"/);
  assert.match(featured, /class="math math-inline"><mjx-container[^>]+jax="CHTML"/);
  assert.match(featured, /<svg[^>]+data-mermaid-version/);
  assert.match(featured, /class="shiki/);
  assert.ok(!files.includes("feed.xml") && !files.includes("sitemap.xml"));

  const manifest: SearchManifest = JSON.parse(await readGzip(join(output, "search/manifest.json.gz")));
  const listDirectory = join(output, "list");
  const hashDirectory = (await readdir(listDirectory)).find((file) => /^[a-f0-9]{16}$/.test(file));
  assert.ok(hashDirectory);
  const display: ListDocument[] = [];
  for (let page = 1; page <= pages; page++) {
    const range = listRange({ chatgpt: conversations.length, codex: 0 }, "all", page)!;
    display.push(...JSON.parse(await readGzip(join(listDirectory, hashDirectory, range.file))));
  }
  assert.deepEqual(display.map(({ id, url }) => ({ id, url })), conversations.map((doc, index) =>
    ({ id: conversationPageId(doc), url: urls[index] })));
  const renderers = await createRenderers(join(workDirectory, "render"), "test");
  const searchDocs = [];
  try {
    for (const conversation of conversations) {
      const attachments = conversation.messages.map(({ attachments }) => attachments.map(({ name }) => ({ name })));
      const rendered = await renderConversation(conversation, base, renderers, attachments);
      searchDocs.push(rendered.search);
    }
  } finally {
    renderers.dispose();
  }
  assert.equal(manifest.version, 3);
  const searchFiles = [manifest.recent, ...manifest.details, ...searchKinds.flatMap((kind) => manifest[kind].map(({ file }) => file))];
  assert.deepEqual((await readdir(join(output, "search"))).sort(), ["manifest.json.gz", ...new Set(searchFiles)].sort());
  for (const file of [manifest.recent, ...manifest.details]) {
    const json = await readGzip(join(output, "search", file));
    const hash = createHash("sha256").update(json).digest("hex").slice(0, 16);
    assert.match(file, new RegExp(`^(recent|details)-${hash}\\.json\\.gz$`));
  }
  const recent: ConversationDetails[] = JSON.parse(await readGzip(join(output, "search", manifest.recent)));
  assert.deepEqual(recent.map(({ url }) => url), urls.slice(0, 20));
  const details: ConversationDetails[] = (await Promise.all(manifest.details.map(async (file) =>
    JSON.parse(await readGzip(join(output, "search", file)))))).flat();
  assert.deepEqual(details.map(({ url }) => url), urls.toReversed());
  assert.ok(details.every((document) => Object.keys(document).join() === "title,description,url"));
  const icu = await readdir(join(output, "assets/icu"));
  assert.deepEqual(icu.sort(), ["LICENSE.txt", "icu_capi.wasm", "tokenize.js"]);
  const shards = new Map();
  for (const kind of searchKinds) {
    for (const [i, shard] of manifest[kind].entries()) {
      assert.equal(shard.end, manifest[kind][i + 1]?.start ?? null);
      assert.match(shard.file, new RegExp(`^${kind}-[a-f0-9]{16}\\.json\\.gz$`));
      const gzip = await readFile(join(output, "search", shard.file));
      const json = gunzipSync(gzip).toString("utf8");
      assert.equal(shard.size, gzip.length);
      assert.deepEqual(gzip, gzipSync(json, { level: 9 }));
      const hash = createHash("sha256").update(json).digest("hex").slice(0, 16);
      assert.equal(shard.file, `${kind}-${hash}.json.gz`);
      assert.ok(shard.size <= 64 * 1024);
      shards.set(shard.file, restoreIndex(kind, json));
    }
  }
  const mixed = "ＤＮＳ Ｌｉｎｕｘ C++ .gitignore /etc/hosts --import example.com 1,234.5 日本語 ÉCOLE Σ ++ もも";
  const sample = { id: "segmentation-example", title: mixed, description: "", headings: "", body: "", code: "" };
  const batches = await collectSegmentations([...searchDocs, sample], { ...search, cache: false }, {
    cacheDirectory: join(workDirectory, "cache"), workDirectory,
  });
  const combined = combineSegmentations(batches.map((batch) => batch.slice(0, -1)))
    .map((document, index, entries) => ({ ...document, id: entries.length - 1 - index }));
  const unsplit = searchKinds.map((kind) => createUnsplitIndex(combined, kind));
  const byId = (a: { id: number }, b: { id: number }) => a.id - b.id;
  for (const [index, browser] of (await checkBrowserSearch(search, base, output, workDirectory, mixed)).entries()) {
    assert.deepEqual(batches[index].at(-1)?.title, browser.sample, browser.name);
    for (const { query, terms, includeCode, order, urls: observed } of browser.searches) {
      const actual = intersectPostings(await collectShardPostings<number>(manifest, async (_, shard) => shards.get(shard.file), terms,
        includeCode ? searchKinds : ["title", "text"]));
      const expected = intersectPostings(await collectPostings(terms, async () => includeCode ? unsplit : unsplit.slice(0, 2)));
      const titleIds = intersectPostings(await collectPostings(terms, async () => [unsplit[0]])).map(({ id }) => id);
      assert.deepEqual(actual.sort(byId), expected.sort(byId), `${browser.name}: ${query}`);
      const expectedUrls = rankSearchResults(expected, titleIds, order).slice(0, 20).map((id) => details[id].url);
      assert.deepEqual(observed, expectedUrls, `${browser.name}: ${query}, ${order}`);
    }
    t.diagnostic(`${browser.name}, 10,000 simulated conversations: ${JSON.stringify(browser.measurements)}`);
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
