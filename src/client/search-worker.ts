import { collectShardPostings, intersectPostings, mergePostings } from "../search/engine.ts";
import { createIndexLoader } from "../search/load-index.ts";
import type { SearchKind, SearchManifest, SearchShard } from "../search/types.ts";
import { rankSearchResults, searchPage } from "./search-results.ts";
import type { WorkerRequest, WorkerResponse } from "./worker-protocol.ts";

let manifest: SearchManifest;
let load: ReturnType<typeof createIndexLoader>;
let currentSearch: number;
let ranked: number[] | undefined;
const send = (response: WorkerResponse) => self.postMessage(response);

self.addEventListener("message", async (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;
  if (request.type === "init") {
    manifest = request.manifest;
    load = createIndexLoader(request.base);
    return;
  }
  const { id } = request;
  if (request.type === "page") {
    if (ranked && currentSearch === request.searchId) {
      send({ type: "page", id, ...searchPage(ranked, request.page) });
    } else {
      send({ type: "error", id });
    }
    return;
  }

  currentSearch = id;
  ranked = undefined;
  const { terms, includeCode, order, cache } = request;
  const loadShard = (kind: SearchKind, shard: SearchShard) => load(kind, shard, cache);
  const titles = collectShardPostings(manifest, loadShard, terms, ["title"]);
  const fullText = Promise.allSettled([
    collectShardPostings(manifest, loadShard, terms, includeCode ? ["text", "code"] : ["text"]),
  ]);
  try {
    const titlePostings = await titles;
    if (id !== currentSearch) return;
    const titleIds = intersectPostings(titlePostings).map((hit) => hit.id).sort((a, b) => b - a);
    send({ type: "title", id, ...searchPage(titleIds, 1) });
    const [text] = await fullText;
    if (id !== currentSearch) return;
    if (text.status === "rejected") throw text.reason;
    const hits = intersectPostings(mergePostings(titlePostings, text.value));
    ranked = rankSearchResults(hits, titleIds, order);
    send({ type: "page", id, ...searchPage(ranked, 1) });
  } catch {
    if (id === currentSearch) send({ type: "error", id });
  }
});
