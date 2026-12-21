import { build } from "esbuild";
import { createHash } from "node:crypto";
import { cp, copyFile, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import { render, search, site, siteBase } from "../../site.config.ts";
import { bodyBucket, bodyDirectory, bucketCount, bucketPrefix, mappingDirectory } from "../archive/bodies.ts";
import type { ConversationBody } from "../archive/bodies.ts";
import { loadAttachments } from "../archive/attachments.ts";
import { restoreChatGPT } from "../archive/chatgpt.ts";
import { restoreCodex } from "../archive/codex.ts";
import type { ListData, ListDocument } from "../archive/list.ts";
import { openArchives, readRecords } from "../archive/manifest.ts";
import { archiveUrl } from "../archive/route.ts";
import { writeSearchManifest } from "../search/build.ts";
import { findBrowsers } from "../search/browsers.ts";
import { buildRuns, streamShards } from "../search/merge.ts";
import { cleanSearchCache, segmentBatches } from "../search/segmentation.ts";
import { searchKinds } from "../search/types.ts";
import type { SearchDocument } from "../search/types.ts";
import { widgetPage } from "../templates/widget.ts";
import { mediaPage } from "../templates/media.ts";
import { archiveShell } from "../templates/pages.ts";
import { publishAttachments, resolveAttachments } from "./attachments.ts";
import { headersFile, pagesHeaders } from "./cache-policy.ts";
import { conversationPageId } from "./conversation.ts";
import type { RenderedConversation } from "./conversation.ts";
import { createJsonWriter } from "./json.ts";
import { writeConversationLists } from "./list.ts";
import { mathFontPackage, queueMath } from "./math-cache.ts";
import { cache, output, root, runBuildOperation } from "./operation.ts";
import { openRenderCache } from "./render-cache.ts";
import { renderInOrder } from "./render-queue.ts";
import type { RenderJob } from "./render-queue.ts";

const searchCache = join(cache, "search");
const renderCache = join(cache, "render");
const base = siteBase();
const args = process.argv.slice(2);
const refreshRender = args.includes("--refresh-render-cache");

async function writeAssets(directory: string, listData: ListData, bodyMap: string[], revision: string, signal: AbortSignal) {
  const assets = join(directory, "assets");
  const icu = join(assets, "icu");
  const icuSource = fileURLToPath(new URL("../", import.meta.resolve("icu")));
  await mkdir(icu, { recursive: true });
  const target = ["chrome120", "firefox121", "safari17"];
  signal.throwIfAborted();
  // Join all writers even when one write fails, before staging can be removed.
  const writes = await Promise.allSettled([
    copyFile(join(root, "src/styles/site.css"), join(assets, "site.css")),
    writeFile(join(directory, "media.html"), mediaPage()),
    writeFile(join(directory, "widget.html"), widgetPage()),
    copyFile(join(root, "src/styles/widget.css"), join(assets, "widget.css")),
    writeWidgetMathAssets(assets),
    build({
      absWorkingDir: root, entryPoints: { "rich-media": "src/client/rich-media.ts", widget: "src/client/widget-frame.ts" }, bundle: true, format: "iife",
      platform: "browser", target, outdir: assets, minify: true, logLevel: "warning",
    }),
    build({
      absWorkingDir: root, entryPoints: { site: "src/client/site.ts", "search-worker": "src/client/search-worker.ts" },
      bundle: true, format: "esm", platform: "browser", target,
      define: {
        __ARCHIVE_CHATGPT_COUNT__: String(listData.counts.chatgpt),
        __ARCHIVE_CODEX_COUNT__: String(listData.counts.codex),
        __ARCHIVE_LIST_HASH__: JSON.stringify(listData.hash),
        __ARCHIVE_BODY_MAP__: JSON.stringify(bodyMap.join(",")),
        __ARCHIVE_DATA_REVISION__: JSON.stringify(revision),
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
  for (const write of writes) if (write.status === "rejected") throw write.reason;
}

async function writeWidgetMathAssets(assets: string) {
  const source = dirname(fileURLToPath(import.meta.resolve("mathjax")));
  const fontSource = dirname(mathFontPackage);
  const target = join(assets, "widget-math");
  const fonts = join(target, "output", "fonts", "mathjax-newcm");
  await Promise.all([
    mkdir(join(target, "input"), { recursive: true }),
    mkdir(fonts, { recursive: true }),
  ]);
  const writes = await Promise.allSettled([
    ...["startup.js", "core.js", "input/tex.js", "output/svg.js", "LICENSE"].map((file) =>
      copyFile(join(source, file), join(target, file))),
    cp(join(source, "input", "tex"), join(target, "input", "tex"), { recursive: true }),
    copyFile(join(fontSource, "svg.js"), join(fonts, "svg.js")),
    cp(join(fontSource, "svg"), join(fonts, "svg"), { recursive: true }),
  ]);
  for (const write of writes) if (write.status === "rejected") throw write.reason;
}

async function writeMathAssets(directory: string, css: string, signal: AbortSignal) {
  const assets = join(directory, "assets");
  const source = join(dirname(mathFontPackage), "chtml", "woff2");
  const fonts = (await readdir(source)).filter((file) => file.endsWith(".woff2"));
  if (fonts.length !== 105) {
    throw new Error(`Expected 105 MathJax New Computer Modern fonts in ${source}, found ${fonts.length}.`);
  }
  const destination = join(assets, "fonts");
  await mkdir(destination);
  for (const file of fonts) {
    signal.throwIfAborted();
    await copyFile(join(source, file), join(destination, file));
  }
  signal.throwIfAborted();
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

async function outputBytes(directory: string, signal: AbortSignal): Promise<number> {
  let bytes = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    signal.throwIfAborted();
    const path = join(directory, entry.name);
    bytes += entry.isDirectory() ? await outputBytes(path, signal) : (await stat(path)).size;
  }
  return bytes;
}

const mib = (bytes: number) => (bytes / (1024 * 1024)).toFixed(1) + " MiB";
const digest = (data: string) => createHash("sha256").update(data).digest("hex");

await runBuildOperation("Build", async (signal) => {
  const start = performance.now();
  const seconds = () => ((performance.now() - start) / 1000).toFixed(1);
  if (!Number.isSafeInteger(render.concurrency) || render.concurrency < 1) {
    throw new Error("render.concurrency in site.config.ts must be a positive integer.");
  }
  const renderLimit = Math.min(4, render.concurrency, availableParallelism());
  const { archives, multiple } = await openArchives(join(root, "archive"), signal);
  const browsers = await findBrowsers(search, signal);
  const sources = [
    { name: "conversations.json", restore: restoreChatGPT },
    { name: "codex.json", restore: restoreCodex },
  ];
  type InputFile = { file: string; size: number; restore: typeof restoreChatGPT };
  const inputs: { archive: (typeof archives)[number]; files: InputFile[] }[] = [];
  let totalInput = 0;
  for (const archive of archives) {
    const files: InputFile[] = [];
    for (const { name, restore } of sources) {
      for (const file of archive.files(name)) {
        signal.throwIfAborted();
        const size = (await stat(await archive.locate(file))).size;
        totalInput += size;
        files.push({ file, size, restore });
      }
    }
    inputs.push({ archive, files });
  }
  signal.throwIfAborted();
  const work = await mkdtemp(join(cache, "build-"));
  let published = false;
  try {
    const staging = join(work, "site");
    await mkdir(staging);
    for (const directory of [bodyDirectory, mappingDirectory, "attachments", "assets"]) {
      signal.throwIfAborted();
      await mkdir(join(staging, directory));
    }
    const renderStarted = performance.now();
    console.log(`Rendering conversations with a parallelism limit of ${renderLimit}.`);
    let attachmentTime = 0;
    const attachmentPublisher = publishAttachments(join(staging, "attachments"), signal);
    const save = (filename: string, contents: string) => {
      signal.throwIfAborted();
      return writeFile(join(staging, filename), contents);
    };
    const { write: writeJson, sizes: jsonSizes } = createJsonWriter(signal);
    const mermaid = JSON.parse(await readFile(join(root, "node_modules/mermaid/package.json"), "utf8"));
    const cached = render.cache ? await openRenderCache(root, join(renderCache, "conversations"), base, refreshRender, work) : undefined;
    const math = queueMath(root, work, render.cache ? join(renderCache, "math.jsonl") : undefined, refreshRender, signal);
    const display: ListDocument[] = [];
    const occurrences = new Map<string, number>();
    const searchInputs: string[] = [];
    const searchDirectory = work;
    let searchBatch: SearchDocument[] = [];
    let batchBytes = 0;
    async function flushSearchBatch() {
      signal.throwIfAborted();
      if (!searchBatch.length) return;
      const path = join(searchDirectory, `input-${searchInputs.length}.json`);
      await writeFile(path, JSON.stringify(searchBatch));
      searchInputs.push(path);
      searchBatch = [];
      batchBytes = 0;
    }
    const mappings = Array.from({ length: bucketCount }, () => new Map<string, string>());
    let hits = 0;
    let regenerated = 0;
    let warnings = 0;
    let firstWarnings: { sequence: number; message: string }[] = [];
    let statusAt = 0;
    async function writeConversationBody(
      { meta }: Pick<RenderedConversation, "meta">, content: { html: string; hasMath: boolean; warnings: string[] }, sequence: number,
    ) {
      warnings += content.warnings.length;
      if (content.warnings.length && (firstWarnings.length < 10 || sequence < firstWarnings[9].sequence)) {
        firstWarnings = firstWarnings.concat(content.warnings.slice(0, 10).map((message) => ({ sequence, message })))
          .sort((a, b) => a.sequence - b.sequence).slice(0, 10);
      }
      const { id, title } = meta;
      const body: ConversationBody = { id, title, hasMath: content.hasMath, html: content.html };
      const json = JSON.stringify(body);
      const hash = digest(json);
      await writeJson(join(staging, bodyDirectory, `${hash}.json.gz`), json);
      mappings[bodyBucket(id)].set(id, hash);
    }
    type RenderContext = { percent: number; entry?: ReturnType<NonNullable<typeof cached>["entry"]> };
    async function* prepareConversations(): AsyncGenerator<RenderJob<RenderContext>> {
      let completedInput = 0;
      for (const { archive, files } of inputs) {
        const attachmentsStarted = performance.now();
        const attachments = await loadAttachments(archive, signal);
        const copyAttachment = attachmentPublisher(archive);
        attachmentTime += performance.now() - attachmentsStarted;
        for (const { file, size, restore } of files) {
          signal.throwIfAborted();
          const records = await readRecords(archive, file);
          for (let index = 0; index < records.length; index++) {
            signal.throwIfAborted();
            const conversation = restore(records[index], attachments);
            records[index] = undefined;
            const id = conversationPageId(conversation);
            const occurrence = (occurrences.get(id) ?? 0) + 1;
            if (!multiple && occurrence > 1) throw new Error(`Duplicate conversation URL ${archiveUrl(base.pathname, { conversation: id })}.`);
            occurrences.set(id, occurrence);
            const pageId = occurrence === 1 ? id : `${id}~${occurrence}`;
            const started = performance.now();
            const resolved = await resolveAttachments(conversation, copyAttachment);
            attachmentTime += performance.now() - started;
            const input = { conversation, pageId, resolved };
            const json = cached && JSON.stringify(input);
            const entry = json === undefined ? undefined : cached?.entry(pageId, json);
            const hit = await entry?.read();
            const percent = (completedInput + size * ((index + 1) / records.length)) / totalInput * 100;
            const context = { percent, entry };
            yield hit ? { context, hit } : { context, input, json };
          }
          completedInput += size;
        }
      }
    }
    const renderResult = await renderInOrder(prepareConversations(), {
      base: base.href, cache: render.cache ? renderCache : undefined, mermaidVersion: mermaid.version,
      refresh: refreshRender, work,
    }, renderLimit, signal, async ({ entry, percent }, result, hit, sequence) => {
      if (hit) {
        hits++;
      } else {
        await entry?.write(result);
        regenerated++;
      }
      const { html, meta, requests, insertions, warnings, search } = result;
      if (requests.length) await math.add({ html, meta, requests, insertions, warnings }, sequence);
      else await writeConversationBody(result, { html, warnings, hasMath: false }, sequence);
      display.push(meta);
      const bytes = Buffer.byteLength(JSON.stringify(search));
      if (searchBatch.length >= 96 || batchBytes + bytes > 2 * 1024 * 1024) await flushSearchBatch();
      searchBatch.push(search);
      batchBytes += bytes;
      if (performance.now() >= statusAt) {
        console.log(`Prepared ${display.length.toLocaleString("en")} conversation fragments (${percent.toFixed(1)}% of input) · ${seconds()} s · ${hits} cache hits, ${regenerated} regenerated`);
        statusAt = performance.now() + 5000;
      }
    });
    const mathStarted = performance.now();
    let mathPageWrites = 0;
    const mathResult = await math.finish(async (page, content, sequence) => {
      const started = performance.now();
      await writeConversationBody(page, content, sequence);
      mathPageWrites += performance.now() - started;
    });
    if (mathResult.css) await writeMathAssets(staging, mathResult.css, signal);
    const mathTime = performance.now() - mathStarted - mathPageWrites;
    for (const { message } of firstWarnings) console.warn(message);
    if (warnings) console.log(`Rendered with ${warnings} Markdown or renderer warning(s). Unsupported content falls back to text.`);
    await flushSearchBatch();
    console.log(`Rendered ${display.length.toLocaleString("en")} conversations (100.0% of input) · ${seconds()} s · ${mib(jsonSizes.json)} body JSON before gzip`);
    console.log(`Conversation render cache: ${hits} hits, ${regenerated} regenerated.${mathResult.reused ? " Reused MathJax cache." : ""}`);
    const duration = (milliseconds: number) => `${(milliseconds / 1000).toFixed(2)} s`;
    console.log(`Rendering stage: ${duration(performance.now() - renderStarted)} elapsed · actual parallelism ${renderResult.parallelism} (${renderResult.workers} workers)`);
    console.log(`Rendering operations (cumulative): conversations ${duration(renderResult.elapsed)} · math ${duration(mathTime)} · attachments ${duration(attachmentTime)}`);

    const chatgpt = display.filter((doc) => doc.source === "chatgpt")
      .sort((a, b) => b.published.localeCompare(a.published));
    const codex = display.filter((doc) => doc.source === "codex");
    const ordered = [...chatgpt, ...codex];
    const { data: listData, pages } = await writeConversationLists(staging, ordered,
      { chatgpt: chatgpt.length, codex: codex.length }, writeJson, signal);
    const bodyMap: string[] = [];
    for (const [bucket, entries] of mappings.entries()) {
      const json = JSON.stringify(Object.fromEntries([...entries].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)));
      const file = `${bucketPrefix(bucket)}-${digest(json)}.json.gz`;
      await writeJson(join(staging, mappingDirectory, file), json);
      bodyMap.push(file);
    }

    const segmentFiles: string[][] = searchInputs.map(() => []);
    console.log(`Segmenting ${display.length.toLocaleString("en")} conversations in ${searchInputs.length} work batches · ${seconds()} s`);
    await segmentBatches(async function* () {
      for (const path of searchInputs) {
        signal.throwIfAborted();
        yield JSON.parse(await readFile(path, "utf8")) as SearchDocument[];
      }
    }, search, {
      browsers, cacheDirectory: searchCache, workDirectory: work, signal,
      refresh: args.includes("--refresh-search-cache"),
    }, async (browser, batch, documents) => {
      const path = join(searchDirectory, `segments-${batch}-${browser}.json`);
      await writeFile(path, JSON.stringify(documents));
      segmentFiles[batch][browser] = path;
    });
    console.log(`Merging search tokens · ${seconds()} s`);
    const ids = ordered.map(({ id }) => id);
    const runs = await buildRuns(work, segmentFiles, new Map(ids.map((id, index) => [id, ids.length - 1 - index])), signal);
    const manifest = await writeSearchManifest(join(staging, "search"), ordered,
      (kind) => streamShards(searchDirectory, runs[kind], kind, signal), writeJson, signal);
    const revision = digest(JSON.stringify([listData.hash, bodyMap, manifest.generation]));
    await writeAssets(staging, listData, bodyMap, revision, signal);
    await save("index.html", archiveShell(base, site.title, revision));
    await save(headersFile, pagesHeaders(base.pathname));
    const bytes = await outputBytes(staging, signal);
    signal.throwIfAborted();
    // Finish publishing or rolling back once the first rename starts.
    await publish(staging, work);
    published = true;
    signal.throwIfAborted();
    if (search.cache) await cleanSearchCache(searchCache, ids, signal);
    await cached?.clean(signal);
    signal.throwIfAborted();
    await math.clean();
    const peak = mib(process.resourceUsage().maxRSS * 1024);
    console.log(`Built ${chatgpt.length} ChatGPT and ${codex.length} Codex conversations, plus ${pages} list batches, in ${seconds()} s.`);
    const reduction = (100 * (1 - jsonSizes.gzip / jsonSizes.json)).toFixed(1);
    console.log(`Output JSON: ${mib(jsonSizes.json)} before compression · ${mib(jsonSizes.gzip)} gzip · ${reduction}% reduction.`);
    console.log(`Output: ${mib(bytes)} · peak Node RSS: ${peak} · search shards: ${searchKinds.map((kind) => `${manifest[kind].length} ${kind}`).join(", ")}.`);
  } finally {
    const previous = join(work, "previous");
    const needsRecovery = !published && await lstat(previous).then(() => true, (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return false;
    });
    if (needsRecovery) console.error(`The previous output is still available at ${previous}.`);
    else await rm(work, { recursive: true, force: true });
  }
});
