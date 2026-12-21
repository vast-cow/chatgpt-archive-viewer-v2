import { bodyBucket, bodyDirectory, bucketPrefix, digestPattern, mappingDirectory, mappingFilePattern } from "../archive/bodies.ts";
import type { ConversationBody } from "../archive/bodies.ts";
import { isConversationId } from "../archive/route.ts";
import { decodeGzip } from "./gzip.ts";

declare const __ARCHIVE_DATA_REVISION__: string;

export const archiveBase = new URL("../", import.meta.url);

const mappings = new Map<number, Map<string, string>>();

export async function fetchArchiveJson(path: string, retry: boolean, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch(new URL(path, archiveBase), { cache: retry ? "reload" : "default", signal });
  if (!response.ok) throw new Error(`Archive data request failed (${response.status})`);
  return decodeGzip(response).json();
}

export async function hasNewArchive(signal?: AbortSignal): Promise<boolean> {
  try {
    const response = await fetch(archiveBase, { cache: "no-cache", signal });
    if (!response.ok) return false;
    const shell = new DOMParser().parseFromString(await response.text(), "text/html");
    const revision = shell.querySelector<HTMLMetaElement>('meta[name="archive-data-revision"]')?.content;
    return Boolean(revision && revision !== __ARCHIVE_DATA_REVISION__);
  } catch {
    return false;
  }
}

async function loadMapping(bucket: number, file: string, retry: boolean, signal: AbortSignal) {
  if (!mappingFilePattern.test(file) || !file.startsWith(bucketPrefix(bucket) + "-")) {
    throw new Error("Invalid archive mapping filename");
  }
  const data = await fetchArchiveJson(`${mappingDirectory}/${file}`, retry, signal);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid archive mapping");
  const entries = Object.entries(data);
  if (entries.some(([id, hash]) =>
    !isConversationId(id) || bodyBucket(id) !== bucket || typeof hash !== "string" || !digestPattern.test(hash))) {
    throw new Error("Invalid archive mapping entries");
  }
  const mapping = new Map<string, string>(entries);
  mappings.set(bucket, mapping);
  return mapping;
}

export async function loadConversation(
  id: string, files: readonly string[], retry: boolean, signal: AbortSignal,
): Promise<ConversationBody | undefined> {
  if (!isConversationId(id)) return;
  const bucket = bodyBucket(id);
  const mapping = mappings.get(bucket) ?? await loadMapping(bucket, files[bucket], retry, signal);
  const hash = mapping.get(id);
  if (!hash) return;
  const data = await fetchArchiveJson(`${bodyDirectory}/${hash}.json.gz`, retry, signal) as Partial<ConversationBody> | null;
  if (data?.id !== id || typeof data.title !== "string" || typeof data.hasMath !== "boolean" || typeof data.html !== "string") {
    throw new Error("Invalid conversation body");
  }
  return { id, title: data.title, hasMath: data.hasMath, html: data.html };
}
