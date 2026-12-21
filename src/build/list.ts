import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { listRange, listSources, pageSize } from "../archive/list.ts";
import type { ListCounts, ListDocument } from "../archive/list.ts";
import type { WriteJson } from "./json.ts";

export async function writeConversationLists(
  directory: string, ordered: ListDocument[], counts: ListCounts, writeJson: WriteJson, signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const hash = createHash("sha256").update(JSON.stringify({ pageSize, counts, ordered })).digest("hex").slice(0, 16);
  const listDirectory = join(directory, "list", hash);
  await mkdir(listDirectory, { recursive: true });

  const written = new Set<string>();
  for (const source of listSources) {
    const count = source === "all" ? ordered.length : counts[source];
    const pageCount = Math.ceil(count / pageSize);
    for (let page = 1; page <= pageCount; page++) {
      signal?.throwIfAborted();
      const range = listRange(counts, source, page);
      if (range && !written.has(range.file)) {
        const entries = ordered.slice(range.start - 1, range.end);
        await writeJson(join(listDirectory, range.file), JSON.stringify(entries));
        written.add(range.file);
      }
    }
  }
  return { data: { counts, hash }, pages: written.size };
}
