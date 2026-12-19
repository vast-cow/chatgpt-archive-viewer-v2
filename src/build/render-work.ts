import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Conversation } from "../archive/types.ts";
import type { PublishedAttachment } from "./attachments.ts";
import type { RenderedConversation } from "./conversation.ts";

export interface RenderInput {
  conversation: Conversation;
  pageId: string;
  resolved: PublishedAttachment[][];
}

export interface WorkerOptions {
  base: string;
  cache: string | undefined;
  mermaidVersion: string;
  refresh: boolean;
  work: string;
}

export type WorkerJob = { sequence: number } & ({ input: string; inputFile?: never } | { inputFile: string; input?: never });
export type StoredResult = { result: RenderedConversation; file?: never } | { file: string; result?: never };
export type WorkerResult = { sequence: number; elapsed: number } & StoredResult;

export async function spillResult(work: string, sequence: number, result: RenderedConversation) {
  // HTML, source copies and search fields account for most of the intermediate data.
  const { html, search } = result;
  const bytes = Buffer.byteLength(html) + Object.values(search).reduce((sum, value) => sum + Buffer.byteLength(value), 0);
  if (bytes < 1024 * 1024) return;
  const path = join(work, `render-result-${sequence}.json`);
  await writeFile(path, JSON.stringify(result));
  return path;
}
