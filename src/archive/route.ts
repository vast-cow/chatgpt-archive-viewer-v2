import { listSources } from "./list.ts";
import type { ListSource } from "./list.ts";
import type { Source } from "./types.ts";

export interface ArchiveRoute {
  conversation?: string;
  source?: ListSource;
  anchor?: string;
}

export function conversationSource(id?: string): Source | undefined {
  if (id?.startsWith("chatgpt/")) return "chatgpt";
  if (id?.startsWith("codex/")) return "codex";
}

export function isConversationId(id: string): boolean {
  return /^(?:chatgpt|codex)\/~?[\w-]+(?:~[1-9]\d*)?$/.test(id);
}

export function parseArchiveRoute(hash: string): ArchiveRoute {
  if (!hash.startsWith("#?")) return {};
  const params = new URLSearchParams(hash.slice(2));
  const source = listSources.find((value) => value === params.get("source"));
  return {
    conversation: params.get("c") ?? undefined,
    source,
    anchor: params.get("anchor") || undefined,
  };
}

export function archiveUrl(basePath: string, { conversation, source, anchor }: ArchiveRoute = {}): string {
  const params = new URLSearchParams();
  if (conversation !== undefined) params.set("c", conversation);
  if (source) params.set("source", source);
  if (anchor) params.set("anchor", anchor);
  const query = params.toString().replace(/^c=[^&]*/, (value) =>
    value.replace(/^c=(chatgpt|codex)%2F/, "c=$1/").replaceAll("%7E", "~"));
  return query ? `${basePath}#?${query}` : basePath;
}
