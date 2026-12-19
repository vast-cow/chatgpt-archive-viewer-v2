import { searchPageSize } from "../search/types.ts";
import type { SearchHit } from "../search/engine.ts";
import type { Label } from "./labels.ts";

export const searchOrderLabels = {
  "full-text-first": "fullTextFirst",
  "title-first": "titleFirst",
  relevance: "relevance",
} as const satisfies Record<string, Label>;

export type SearchOrder = keyof typeof searchOrderLabels;

export function rankSearchResults(hits: SearchHit[], titleIds: readonly number[], order: SearchOrder) {
  const titles = new Set(titleIds);
  const bonus = ({ id, score }: SearchHit) => score + (titles.has(id) ? 10 : 0);
  return hits.sort((a, b) => {
    if (order === "title-first") {
      const titleOrder = Number(titles.has(b.id)) - Number(titles.has(a.id));
      if (titleOrder || titles.has(a.id)) return titleOrder || b.id - a.id;
    }
    return (order === "relevance" ? bonus(b) - bonus(a) : b.score - a.score) || b.id - a.id;
  }).map(({ id }) => id);
}

export function searchPage(ids: readonly number[], page: number) {
  const start = (page - 1) * searchPageSize;
  return { count: ids.length, ids: ids.slice(start, start + searchPageSize) };
}
