# ChatGPT Archive Viewer

Builds a private static site from a ChatGPT and Codex export with Node.js 22.18 or later on the Node.js 22 release line. Extract the export into `archive/` so `archive/export_manifest.json` is present.

```sh
npm ci
npm run build
npm run preview
```

Open [the local preview](http://127.0.0.1:4173/) with JavaScript enabled. Use the All, ChatGPT, and Codex tabs to browse conversations. The viewer supports Japanese and English interface text, alternate ChatGPT paths, and optional code search. Use a message’s **Permalink** to reopen it, including when it belongs to an alternate path. The full-text index covers the path selected at export time.

For subsequent viewing, run `npm run preview` to serve the existing `dist/`. By default, the preview listens on all IPv4 interfaces (`0.0.0.0`). Use `npm run preview -- --host 127.0.0.1 --port 8080` to choose the listen address and port. Run `npm run build` again to reflect changes to archives or source files. To host `dist/` on a private static server under a subdirectory, set `site.basePath` in `site.config.ts` before building. For example, with `site.basePath = "/private/archive/"`, open `/private/archive/#?source=codex` to browse Codex conversations. Set `site.title` there to change the title.

Run `npm run check` for type checking, `npm test` for automated verification, or `npm run clean` to remove the build output and caches. Tests use synthetic data and temporary build directories. The browser tests run in every enabled search browser.

On Linux, `npm run build` and `npm run clean` require the util-linux `flock` command on `PATH`. Only one build or clean can run at a time. If a build is forcibly terminated on Linux, the next build or clean recovers any previous output left mid-replacement and removes abandoned build work.

The build reads `archive/` without modifying it and copies referenced files into `dist/`. Keep the input, output, and caches private. The viewer displays supported local image files and provides download links for other attachments.

## Archive inputs

For a single export, place its manifest at `archive/export_manifest.json`. To combine exports, extract each into its own immediate child directory, such as `archive/personal/export_manifest.json` and `archive/work/export_manifest.json`. Folder names can include spaces and Japanese characters. A single child export also works. Choose one layout per build. A root export can still contain its own manifest-listed subdirectories, such as `sites/`.

All conversations share the browse tabs and search. Every copy gets a URL and a search entry, including copies with identical content. For each service and conversation ID, the first copy uses a URL such as `/#?c=chatgpt/example`. Later copies get suffixes such as `/#?c=chatgpt/example~2` and `/#?c=chatgpt/example~3`. Numbering follows descending folder-name order, using the export's original order within each folder. Adding, removing, or renaming folders can change which copy an existing URL points to.

Attachments are resolved within their own export. The build stores identical attachment content once across all exports.

The viewer loads a single `index.html`. The sidebar fetches up to 50 entries at a time. On mobile, open **Conversations** to load the list after following a conversation link. Use **Load more** to fetch the next batch. Each tab keeps its loaded entries and scroll position. A conversation URL selects its service by default. Add `source=all` to keep the All tab, or add `anchor=message-xyz` to open a specific message. For example, `/#?c=chatgpt/example&source=all&anchor=message-xyz` opens the message with All selected.

## Rendering cache

The build reuses conversation HTML fragments, search text, and MathJax results from `.cache/render/`. It resolves attachments and generates the shared page layout on every build. It stores rendered conversations as JSON and splits the conversation ID lookup into 256 files. The browser fetches the relevant lookup file and body on demand. Use `npm run build -- --refresh-render-cache` to regenerate rendering data. Set `render.cache` in `site.config.ts` to `false` to skip render cache reads, writes, and cleanup. Search caching has its own settings and refresh flag.

Set `render.concurrency` to a positive integer to limit simultaneous conversation renders. The default is four or the CPU parallelism available to Node.js, whichever is lower. Set it to `1` to render on the main thread. Build logs show the parallelism used, cache hits, and cumulative operation times alongside rendering-stage elapsed time.

For an archive whose generated conversation data is about 1 GiB, plan for at least 1 GiB of additional cache space, plus temporary space while a build stages the next output. `npm run clean` removes the rendering cache along with the build output and search cache.

## Browser caching

`npm run build` writes `dist/_headers` for [Cloudflare Pages static assets](https://developers.cloudflare.com/pages/configuration/headers/), with URL rules scoped to the configured `site.basePath`. `npm run preview` applies the same cache policy. The local server responds with `304 Not Modified` when the browser revalidates an unchanged file using its `ETag`.

The build stores conversation bodies, ID lookups, list batches, and search data as `.json.gz` files using gzip level 9. The viewer decompresses them with the browser's `DecompressionStream` API. Serve these files as `application/gzip` with no `Content-Encoding` header and exclude them from dynamic compression. Preview and the generated Cloudflare Pages headers use `Cache-Control: no-transform` for these files. Deploy the entire rebuilt `dist/` together so the viewer and its data use the same format.

| Files | Browser cache policy |
| --- | --- |
| Content-hashed conversation bodies, ID lookup files, list JSON, search JSON, and JavaScript chunks | Reuse for one year |
| Attached images | Reuse for 30 days |
| MathJax fonts and ICU4X files | Reuse for one day |
| `.bin` attachments | Do not store in the HTTP cache |
| `index.html`, CSS, `site.js`, `search-worker.js`, `search/manifest.json.gz`, and other files | Revalidate before each reuse |

Personal data in the archive, including conversation text and images, can remain in the browser's private cache on the device. This includes files that require revalidation. Clearing the browser cache removes cached copies. Files saved through a download can remain on the device separately.

## Search browsers

The build segments conversations with Chromium, WebKitGTK, and ICU4X by default. On Linux, install Chromium (`chromium` or `chromium-browser`), WebKitGTK’s `MiniBrowser`, and `Xvfb`. Install the distribution package that provides `MiniBrowser`, often a WebKitGTK development package. ICU4X is included in the project's npm dependencies and is always used to build the index.

Configure `search` in `site.config.ts`. Set each `search.browsers` entry to `true` to auto-detect it, `false` to disable it, or an executable path such as `"/opt/google/chrome/google-chrome"`. Google Chrome (`google-chrome` or `google-chrome-stable`) and Firefox (`firefox`) are disabled by default. Enable them through `search.browsers.chrome` and `search.browsers.firefox` if desired. The build requires at least one enabled browser and checks that every enabled executable is available. If WebKitGTK is enabled, `Xvfb` must be on `PATH`. A failed build preserves the previous `dist/`.

Set `search.concurrency` to limit simultaneous browsers and `search.timeout` to set startup and per-batch deadlines in milliseconds. The builder processes at most 96 conversations or 2 MiB of searchable text per work batch, and transfers uncached text in requests targeting 1 MiB. A larger conversation travels on its own.

The build combines vocabulary from the enabled browsers and ICU4X, keeping the highest count per word and field. It reuses per-conversation results in `.cache/search/` for unchanged searchable content and segmenter versions. Disabling a browser keeps its cache available for reuse when re-enabled. After a successful build it removes entries for deleted or renamed conversations, including entries from disabled browsers. Use `npm run build -- --refresh-search-cache` to regenerate results for all enabled browsers and ICU4X. Setting `search.cache` to `false` bypasses cache reads, writes, and cleanup even with the refresh flag.

The search dialog loads the 20 latest conversations on open. Search uses separate title, text, and code indexes, with results displayed 20 at a time. Visitors use their browser's own `Intl.Segmenter` when available and load ICU4X on the first search otherwise. Serve `assets/icu/icu_capi.wasm` with `Content-Type: application/wasm`. If full-text search fails temporarily, visitors can continue searching titles and use **Retry** to restore full-text and code search.
