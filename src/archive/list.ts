import type { DisplayDocument } from "../search/types.ts";
import type { Source } from "./types.ts";

export interface ListDocument extends DisplayDocument {
  source: Source;
  messageCount: number;
  untitled?: boolean;
}

export type ListSource = Source | "all";
export type ListCounts = Record<Source, number>;
export type ListData = { counts: ListCounts; hash: string };

export const listSources = ["all", "chatgpt", "codex"] as const;
export const pageSize = 50;

export function listRange(counts: ListCounts, source: ListSource, page: number) {
  const offset = source === "codex" ? counts.chatgpt : 0;
  const last = source === "chatgpt" ? counts.chatgpt : counts.chatgpt + counts.codex;
  const start = offset + (page - 1) * pageSize + 1;
  if (page < 1 || start > last) return;
  const end = Math.min(start + pageSize - 1, last);
  return { start, end, file: `${start}-${end}.json` };
}

export function listPath(source: ListSource, page = 1) {
  if (source === "all" && page === 1) return "/";
  return `/list/${source}-${page}.html`;
}
