import type { SearchManifest } from "../search/types.ts";
import type { SearchOrder } from "./search-results.ts";

export type WorkerRequest =
  | { type: "init"; base: string; manifest: SearchManifest }
  | { type: "search"; id: number; terms: string[]; includeCode: boolean; order: SearchOrder; cache?: RequestCache }
  | { type: "page"; id: number; searchId: number; page: number };

export interface SearchPage {
  count: number;
  ids: number[];
}

export type WorkerResponse =
  | ({ type: "title" | "page"; id: number } & SearchPage)
  | { type: "error"; id: number };
