import { collectShardPostings, intersectPostings } from "../search/engine.ts";
import { createIndexLoader } from "../search/load-index.ts";
import type { SearchManifest } from "../search/types.ts";

let loader: { base: string; load: ReturnType<typeof createIndexLoader> } | undefined;

export async function searchTitles(base: string, manifest: SearchManifest, terms: string[], cache?: RequestCache) {
  if (loader?.base !== base) loader = { base, load: createIndexLoader(base) };
  const { load } = loader;
  const postings = await collectShardPostings(manifest, (kind, shard) => load(kind, shard, cache), terms, ["title"]);
  return intersectPostings(postings).map(({ id }) => id).sort((a, b) => b - a);
}
