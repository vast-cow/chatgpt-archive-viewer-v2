# ChatGPT Archive Viewer

Builds a private static site from a ChatGPT and Codex export with Node.js 22.18 or later on the Node.js 22 release line. Extract the export into `archive/` so `archive/export_manifest.json` is present.

```sh
npm ci
npm run preview
```

Open [the local preview](http://127.0.0.1:4173/). The viewer supports Japanese and English interface text, conversation filters, alternate ChatGPT paths, and optional code search. Use a message’s **Permalink** to reopen it, including when it belongs to an alternate path. The full-text index covers the path selected at export time.

Run `npm run build` to generate `dist/` or `npm run serve` to serve an existing build on `127.0.0.1`. To host `dist/` on a private static server under a subdirectory, set `site.basePath` in `site.config.ts` before building. Set `site.title` there to change the title. Date and model filters use the metadata supplied by the export. Some Codex exports omit these fields.

Run `npm run check` for type checking, `npm test` for automated verification, or `npm run clean` to remove the build output and caches. Tests use synthetic data and temporary build directories. The browser tests run in every enabled search browser.

The build reads `archive/` without modifying it and copies referenced files into `dist/`. Keep the input, output, and caches private. The viewer displays supported local image files and provides download links for other attachments.

## Search browsers

The build uses installed browsers to segment conversations. On Linux, install Google Chrome (`google-chrome` or `google-chrome-stable`), Chromium (`chromium` or `chromium-browser`), Firefox (`firefox`), and WebKitGTK’s `MiniBrowser` to index vocabulary from all four. WebKitGTK also requires `Xvfb`. Install the distribution package that provides `MiniBrowser`, often a WebKitGTK development package.

Configure `search` in `site.config.ts`. Set each `search.browsers` entry to `true` to auto-detect it, `false` to disable it, or an executable path such as `"/opt/google/chrome/google-chrome"`. The build requires at least one enabled browser and checks that every enabled executable is available. If WebKitGTK is enabled, `Xvfb` must be on `PATH`. A failed build preserves the previous `dist/`.

Set `search.concurrency` to limit simultaneous browsers and `search.timeout` to set startup and per-batch deadlines in milliseconds. The builder processes at most 96 conversations or 2 MiB of searchable text per work batch, and transfers uncached text in requests targeting 1 MiB. A larger conversation travels on its own.

The build reuses per-conversation results in `.cache/search/` for unchanged searchable content and browser versions. After a successful build it removes obsolete entries, including entries from disabled browsers. Use `npm run build -- --refresh-search-cache` to regenerate results for all enabled browsers. Setting `search.cache` to `false` bypasses cache reads, writes, and cleanup even with the refresh flag.

Visitors use their browser’s own `Intl.Segmenter`. Browsers without full-text support can search conversation titles. If full-text search fails temporarily, visitors can continue searching titles and use **Retry** to restore full-text and code search.
