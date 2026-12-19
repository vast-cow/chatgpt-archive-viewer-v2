import MiniSearch from "minisearch";
import type { Options } from "minisearch";
import { codeFields, textFields, titleFields } from "./types.ts";
import type { SearchId, SearchField, SearchKind, SearchManifest, SearchShard } from "./types.ts";

const weights: Record<SearchField, number> = { title: 10, headings: 5, description: 3, body: 1, code: 0.5 };
const fields = { title: titleFields, text: textFields, code: codeFields };
export const fieldsFor = (kind: SearchKind) => fields[kind];
export interface IndexedDocument<Id extends SearchId> extends Partial<Record<SearchField, string[]>> { id: Id }

function miniSearchOptions<Id extends SearchId>(kind: SearchKind): Options<IndexedDocument<Id>> {
  return {
    fields: [...fieldsFor(kind)],
    stringifyField: (tokens) => JSON.stringify(tokens),
    tokenize: (tokens) => JSON.parse(tokens),
    processTerm: (term) => term,
    searchOptions: { tokenize: (term) => [term] },
  };
}

export function createIndex<Id extends SearchId>(kind: SearchKind, documents: Iterable<IndexedDocument<Id>>) {
  const index = new MiniSearch(miniSearchOptions<Id>(kind));
  for (const document of documents) index.add(document);
  return index;
}

export function restoreIndex<Id extends SearchId = number>(kind: SearchKind, json: string) {
  return MiniSearch.loadJSON(json, miniSearchOptions<Id>(kind));
}

function prefixEnd(term: string): string | null {
  for (let index = term.length - 1; index >= 0; index--) {
    const unit = term.charCodeAt(index);
    if (unit < 0xffff) return term.slice(0, index) + String.fromCharCode(unit + 1);
  }
  return null;
}

export function matchingShards(shards: SearchShard[], term: string, prefix: boolean): SearchShard[] {
  const end = prefix ? prefixEnd(term) : null;
  return shards.filter((shard) => (shard.end === null || shard.end > term) &&
    (prefix ? end === null || shard.start < end : shard.start <= term));
}

export interface SearchHit<Id extends SearchId = number> { id: Id; score: number }

export function collectPostings<Id extends SearchId>(
  terms: readonly string[],
  indexesFor: (term: string, prefix: boolean) => Promise<MiniSearch<IndexedDocument<Id>>[]>,
) {
  return Promise.all(terms.map(async (term, index) => {
    const prefix = index === terms.length - 1;
    const hits = new Map<Id, number>();
    for (const shard of await indexesFor(term, prefix)) {
      for (const result of shard.search(term, { prefix })) {
        const id = result.id as Id;
        let score = hits.get(id) ?? 0;
        for (const [matched, fields] of Object.entries(result.match)) {
          for (const field of fields) {
            const weight = weights[field as SearchField] * (matched === term ? 2 : 1);
            score = Math.max(score, weight);
          }
        }
        hits.set(id, score);
      }
    }
    return hits;
  }));
}

export function intersectPostings<Id extends SearchId>(postings: Map<Id, number>[]): SearchHit<Id>[] {
  if (!postings.length) return [];
  const [smallest, ...remaining] = [...postings].sort((a, b) => a.size - b.size);
  const matches: SearchHit<Id>[] = [];
  for (const [id, firstScore] of smallest) {
    let score = firstScore;
    for (const posting of remaining) {
      const weight = posting.get(id);
      if (weight === undefined) {
        score = 0;
        break;
      }
      score += weight;
    }
    if (score) matches.push({ id, score });
  }
  return matches;
}

export function collectShardPostings<Id extends SearchId>(
  manifest: Pick<SearchManifest, SearchKind>,
  load: (kind: SearchKind, shard: SearchShard) => Promise<MiniSearch<IndexedDocument<Id>>>,
  terms: readonly string[],
  kinds: readonly SearchKind[],
) {
  return collectPostings(terms, (term, prefix) =>
    Promise.all(kinds.flatMap((kind) => matchingShards(manifest[kind], term, prefix).map((shard) => load(kind, shard)))));
}

export function mergePostings<Id extends SearchId>(titles: Map<Id, number>[], fullText: Map<Id, number>[]) {
  for (const [index, posting] of fullText.entries()) {
    const merged = titles[index];
    for (const [id, score] of posting) {
      if (score > (merged.get(id) ?? 0)) merged.set(id, score);
    }
  }
  return titles;
}
