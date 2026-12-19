import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { listPath, listRange, listSources, pageSize } from "../archive/list.ts";
import type { ListCounts, ListDocument } from "../archive/list.ts";
import { archiveListPage } from "../templates/pages.ts";

export async function writeConversationLists(
  directory: string, base: URL, ordered: ListDocument[], counts: ListCounts, signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const hash = createHash("sha256").update(JSON.stringify({ pageSize, counts, ordered })).digest("hex").slice(0, 16);
  const listDirectory = join(directory, "list", hash);
  await mkdir(listDirectory, { recursive: true });

  const written = new Set<string>();
  let pages = 0;
  for (const source of listSources) {
    const count = source === "all" ? ordered.length : counts[source];
    const pageCount = Math.max(1, Math.ceil(count / pageSize));
    for (let page = 1; page <= pageCount; page++) {
      signal?.throwIfAborted();
      const range = listRange(counts, source, page);
      const entries = range ? ordered.slice(range.start - 1, range.end) : [];
      if (range && !written.has(range.file)) {
        await writeFile(join(listDirectory, range.file), JSON.stringify(entries));
        written.add(range.file);
      }
      signal?.throwIfAborted();
      const filename = listPath(source, page).slice(1) || "index.html";
      await writeFile(join(directory, filename), archiveListPage(base, entries, source, page, pageCount));
      pages++;
    }
  }
  return { data: { counts, hash }, pages };
}
