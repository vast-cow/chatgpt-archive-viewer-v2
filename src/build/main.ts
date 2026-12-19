import { build } from "esbuild";
import { copyFile, mkdir, mkdtemp, open, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { render, search, site, siteBase } from "../../site.config.ts";
import { loadAttachments } from "../archive/attachments.ts";
import { restoreChatGPT } from "../archive/chatgpt.ts";
import { restoreCodex } from "../archive/codex.ts";
import type { ListData, ListDocument } from "../archive/list.ts";
import { openArchive, readRecords } from "../archive/manifest.ts";
import { createRenderers } from "../markdown/renderers.ts";
import { writeSearchManifest } from "../search/build.ts";
import { findBrowsers } from "../search/browsers.ts";
import { buildRuns, streamShards } from "../search/merge.ts";
import { cleanSearchCache, segmentBatches } from "../search/segmentation.ts";
import { searchKinds } from "../search/types.ts";
import type { SearchDocument } from "../search/types.ts";
import { layout, notFoundPage, sidebar } from "../templates/pages.ts";
import { publishAttachments, resolveAttachments } from "./attachments.ts";
import { conversationPath, renderConversation } from "./conversation.ts";
import type { RenderedConversation } from "./conversation.ts";
import { writeConversationLists } from "./list.ts";
import { mathFontPackage, queueMath } from "./math-cache.ts";
import { openRenderCache } from "./render-cache.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const output = join(root, "dist");
const cache = join(root, ".cache");
const searchCache = join(cache, "search");
const renderCache = join(cache, "render");
const base = siteBase();
const args = process.argv.slice(2);
const refreshRender = args.includes("--refresh-render-cache");
if (!Number.isSafeInteger(render.concurrency) || render.concurrency < 1) {
  throw new Error("render.concurrency in site.config.ts must be a positive integer.");
}

async function writeAssets(directory: string, listData: ListData) {
  const assets = join(directory, "assets");
  const icu = join(assets, "icu");
  const icuSource = fileURLToPath(new URL("../", import.meta.resolve("icu")));
  await mkdir(icu, { recursive: true });
  const target = ["chrome120", "firefox121", "safari17"];
  await Promise.all([
    copyFile(join(root, "src/styles/site.css"), join(assets, "site.css")),
    build({
      absWorkingDir: root, entryPoints: { site: "src/client/site.ts", "search-worker": "src/client/search-worker.ts" },
      bundle: true, format: "esm", platform: "browser", target,
      define: {
        __ARCHIVE_CHATGPT_COUNT__: String(listData.counts.chatgpt),
        __ARCHIVE_CODEX_COUNT__: String(listData.counts.codex),
        __ARCHIVE_LIST_HASH__: JSON.stringify(listData.hash),
      },
      outdir: assets, splitting: true, minify: true, logLevel: "warning", chunkNames: "[name]-[hash]",
    }),
    // Keep ICU4X in its own entry so failed module loads can be retried independently.
    build({
      absWorkingDir: root, entryPoints: ["src/search/icu-tokenizer.ts"],
      bundle: true, format: "esm", platform: "browser", target, external: ["fs"],
      outfile: join(icu, "tokenize.js"), minify: true, logLevel: "warning",
    }),
    copyFile(join(icuSource, "icu_capi.wasm"), join(icu, "icu_capi.wasm")),
    copyFile(join(icuSource, "LICENSE"), join(icu, "LICENSE.txt")),
  ]);
}

async function writeMathAssets(directory: string, css: string) {
  const assets = join(directory, "assets");
  const source = join(dirname(mathFontPackage), "chtml", "woff2");
  const fonts = (await readdir(source)).filter((file) => file.endsWith(".woff2"));
  if (fonts.length !== 105) {
    throw new Error(`Expected 105 MathJax New Computer Modern fonts in ${source}, found ${fonts.length}.`);
  }
  const destination = join(assets, "fonts");
  await mkdir(destination);
  for (const file of fonts) await copyFile(join(source, file), join(destination, file));
  await writeFile(join(assets, "mathjax.css"), css);
}

async function publish(staging: string, work: string) {
  const previous = join(work, "previous");
  let moved = false;
  try {
    await rename(output, previous);
    moved = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  try {
    await rename(staging, output);
  } catch (error) {
    if (moved) await rename(previous, output);
    throw error;
  }
}

async function outputBytes(directory: string): Promise<number> {
  let bytes = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    bytes += entry.isDirectory() ? await outputBytes(path) : (await stat(path)).size;
  }
  return bytes;
}

const start = performance.now();
const seconds = () => ((performance.now() - start) / 1000).toFixed(1);
const mib = (bytes: number) => (bytes / (1024 * 1024)).toFixed(1) + " MiB";
const browsers = await findBrowsers(search);
const archive = await openArchive(join(root, "archive"));
const fileGroups = [
  { files: archive.files("conversations.json"), restore: restoreChatGPT },
  { files: archive.files("codex.json"), restore: restoreCodex },
];
const sizes = new Map<string, number>();
for (const { files } of fileGroups) {
  for (const file of files) sizes.set(file, (await stat(await archive.locate(file))).size);
}
const totalInput = [...sizes.values()].reduce((sum, size) => sum + size, 0);
await mkdir(cache, { recursive: true, mode: 0o700 });
const lockPath = join(cache, "build.lock");
const lock = await open(lockPath, "wx").catch((error: NodeJS.ErrnoException) => {
  if (error.code === "EEXIST") throw new Error("A build is already running or left a lock in .cache/build.lock.");
  throw error;
});

let work: string | undefined;
let published = false;
try {
  work = await mkdtemp(join(cache, "build-"));
  const staging = join(work, "site");
  await mkdir(staging);
  for (const directory of ["chatgpt", "codex", "attachments", "assets"]) await mkdir(join(staging, directory));
  const attachments = await loadAttachments(archive);
  const copyAttachment = publishAttachments(archive, join(staging, "attachments"));
  const save = (filename: string, contents: string) => writeFile(join(staging, filename), contents);
  const mermaid = JSON.parse(await readFile(join(root, "node_modules/mermaid/package.json"), "utf8"));
  const cached = render.cache ? await openRenderCache(root, join(renderCache, "conversations"), base, refreshRender) : undefined;
  const renderers = await createRenderers(render.cache ? renderCache : undefined, mermaid.version, refreshRender);
  const math = queueMath(root, work, render.cache ? join(renderCache, "math.jsonl") : undefined, refreshRender);
  const display: ListDocument[] = [];
  const paths = new Set<string>();
  const searchInputs: string[] = [];
  const searchDirectory = work;
  let searchBatch: SearchDocument[] = [];
  let batchBytes = 0;
  async function flushSearchBatch() {
    if (!searchBatch.length) return;
    const path = join(searchDirectory, `input-${searchInputs.length}.json`);
    await writeFile(path, JSON.stringify(searchBatch));
    searchInputs.push(path);
    searchBatch = [];
    batchBytes = 0;
  }
  let completedInput = 0;
  let htmlBytes = 0;
  let hits = 0;
  let regenerated = 0;
  let warnings = 0;
  let firstWarnings: { sequence: number; message: string }[] = [];
  let statusAt = 0;
  async function writeConversationPage(
    { meta }: Pick<RenderedConversation, "meta">, content: { html: string; hasMath: boolean; warnings: string[] }, sequence: number,
  ) {
    warnings += content.warnings.length;
    if (content.warnings.length && (firstWarnings.length < 10 || sequence < firstWarnings[9].sequence)) {
      firstWarnings = firstWarnings.concat(content.warnings.slice(0, 10).map((message) => ({ sequence, message })))
        .sort((a, b) => a.sequence - b.sequence).slice(0, 10);
    }
    const { id, title, source, url } = meta;
    const html = layout(base, `${title} · ${site.title}`, sidebar(base, { current: id, source }), content.html, content.hasMath);
    await save(url.slice(base.pathname.length), html);
    htmlBytes += Buffer.byteLength(html);
  }
  try {
    for (const { files, restore } of fileGroups) {
      for (const file of files) {
        const records = await readRecords(archive, file);
        const size = sizes.get(file)!;
        for (const [index, raw] of records.entries()) {
          const conversation = restore(raw, attachments);
          const path = conversationPath(conversation);
          if (paths.has(path)) throw new Error(`Duplicate conversation URL ${path}.`);
          paths.add(path);
          const resolved = await resolveAttachments(conversation, copyAttachment);
          const entry = cached?.entry(conversation, resolved);
          let result = await entry?.read();
          if (result) {
            hits++;
          } else {
            result = await renderConversation(conversation, base, renderers, resolved);
            await entry?.write(result);
            regenerated++;
          }
          const sequence = display.length;
          if (result.requests.length) {
            const { html, meta, requests, insertions, warnings } = result;
            await math.add({ html, meta, requests, insertions, warnings }, sequence);
          } else {
            await writeConversationPage(result, { ...result, hasMath: false }, sequence);
          }
          display.push(result.meta);
          const bytes = Buffer.byteLength(JSON.stringify(result.search));
          if (searchBatch.length >= 96 || batchBytes + bytes > 2 * 1024 * 1024) await flushSearchBatch();
          searchBatch.push(result.search);
          batchBytes += bytes;
          if (performance.now() >= statusAt) {
            const percent = (completedInput + size * ((index + 1) / records.length)) / totalInput * 100;
            console.log(`Rendered ${display.length.toLocaleString("en")} conversations (${percent.toFixed(1)}% of input) · ${seconds()} s · ${mib(htmlBytes)} HTML`);
            statusAt = performance.now() + 5000;
          }
        }
        completedInput += size;
      }
    }
  } finally {
    renderers.dispose();
  }
  const mathResult = await math.finish(writeConversationPage);
  if (mathResult.css) await writeMathAssets(staging, mathResult.css);
  for (const { message } of firstWarnings) console.warn(message);
  if (warnings) console.log(`Rendered with ${warnings} Markdown or renderer warning(s). Unsupported content falls back to text.`);
  await flushSearchBatch();
  console.log(`Rendered ${display.length.toLocaleString("en")} conversations (100.0% of input) · ${seconds()} s · ${mib(htmlBytes)} HTML`);
  console.log(`Conversation render cache: ${hits} hits, ${regenerated} regenerated.${mathResult.reused ? " Reused MathJax cache." : ""}`);

  const chatgpt = display.filter((doc) => doc.source === "chatgpt")
    .sort((a, b) => b.published.localeCompare(a.published));
  const codex = display.filter((doc) => doc.source === "codex");
  const ordered = [...chatgpt, ...codex];
  const { data: listData, pages } = await writeConversationLists(staging, base, ordered,
    { chatgpt: chatgpt.length, codex: codex.length });
  await writeAssets(staging, listData);
  await save("404.html", notFoundPage(base));

  const segmentFiles: string[][] = searchInputs.map(() => []);
  console.log(`Segmenting ${display.length.toLocaleString("en")} conversations in ${searchInputs.length} work batches · ${seconds()} s`);
  await segmentBatches(async function* () {
    for (const path of searchInputs) yield JSON.parse(await readFile(path, "utf8")) as SearchDocument[];
  }, search, {
    browsers, cacheDirectory: searchCache, workDirectory: work,
    refresh: args.includes("--refresh-search-cache"),
  }, async (browser, batch, documents) => {
    const path = join(searchDirectory, `segments-${batch}-${browser}.json`);
    await writeFile(path, JSON.stringify(documents));
    segmentFiles[batch][browser] = path;
  });
  console.log(`Merging search tokens · ${seconds()} s`);
  const ids = ordered.map(({ id }) => id);
  const runs = await buildRuns(work, segmentFiles, new Map(ids.map((id, index) => [id, ids.length - 1 - index])));
  const manifest = await writeSearchManifest(join(staging, "search"), ordered,
    (kind) => streamShards(searchDirectory, runs[kind], kind));
  const bytes = await outputBytes(staging);
  await publish(staging, work);
  published = true;
  if (search.cache) await cleanSearchCache(searchCache, ids);
  await cached?.clean();
  await math.clean();
  const peak = mib(process.resourceUsage().maxRSS * 1024);
  console.log(`Built ${chatgpt.length} ChatGPT and ${codex.length} Codex conversations, plus ${pages} list pages, in ${seconds()} s.`);
  console.log(`Output: ${mib(bytes)} · peak Node RSS: ${peak} · search shards: ${searchKinds.map((kind) => `${manifest[kind].length} ${kind}`).join(", ")}.`);
} finally {
  try {
    if (work) {
      const previous = join(work, "previous");
      const needsRecovery = !published && await stat(previous).then(() => true, (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return false;
      });
      if (needsRecovery) console.error(`The previous output is still available at ${previous}.`);
      else await rm(work, { recursive: true, force: true });
    }
  } finally {
    await lock.close();
    await rm(lockPath, { force: true });
  }
}
