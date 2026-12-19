import type { Archive } from "./manifest.ts";
import { readRecords } from "./manifest.ts";
import type { Attachment } from "./types.ts";

interface LibraryFile {
  file_id?: string;
  id?: string;
  file_name?: string;
  origination_thread_id?: string;
  origination_message_id?: string;
}

export type ResolveAttachment = (pointer?: string, name?: string, libraryId?: string) => Attachment;
const filename = (value: string) => value.replace(/\\/g, "/").split("/").at(-1) || "Attachment";

export function attachmentKey(pointer: string): string {
  return pointer.replace(/^(?:sediment|file-service):\/\//, "").replace(/\.dat$/i, "");
}

export async function loadAttachments(archive: Archive, signal?: AbortSignal) {
  const library = new Map<string, LibraryFile>();
  const origins = new Map<string, LibraryFile[]>();
  const names = new Map<string, string>();
  const storage = new Map(archive.assetPaths);
  for (const file of archive.files("conversation_asset_file_names.json")) {
    signal?.throwIfAborted();
    const data = await archive.read(file);
    if (!data || typeof data !== "object" || Array.isArray(data) ||
        Object.values(data).some((value) => typeof value !== "string")) {
      throw new Error(`Expected an attachment name map in ${file}.`);
    }
    for (const [path, name] of Object.entries(data)) {
      names.set(attachmentKey(path), name);
      if (!storage.has(path)) storage.set(path, path);
    }
  }
  for (const file of archive.files("library_files.json")) {
    signal?.throwIfAborted();
    for (const entry of await readRecords(archive, file) as LibraryFile[]) {
      if (entry.id) library.set(entry.id, entry);
      if (entry.file_id) library.set(attachmentKey(entry.file_id), entry);
      if (entry.origination_thread_id && entry.origination_message_id) {
        const key = JSON.stringify([entry.origination_thread_id, entry.origination_message_id]);
        const group = origins.get(key) ?? [];
        group.push(entry);
        origins.set(key, group);
      }
    }
  }
  const resolve: ResolveAttachment = (pointer, name, libraryId) => {
    const id = pointer ? attachmentKey(pointer) : "";
    const record = library.get(libraryId ?? "") ?? library.get(id);
    const key = record?.file_id ? attachmentKey(record.file_id) : id;
    const path = storage.get(key + ".dat") ?? storage.get(id + ".dat") ?? storage.get(key) ??
      storage.get(id) ?? (record?.file_id ? key + ".dat" : undefined);
    return { name: filename(name || record?.file_name || names.get(key) || names.get(id) || id || "Attachment"), path };
  };
  return {
    resolve,
    forMessage(conversationId: string, messageId: string) {
      return (origins.get(JSON.stringify([conversationId, messageId])) ?? [])
        .map((record) => resolve(record.file_id, undefined, record.id));
    },
  };
}

export type Attachments = Awaited<ReturnType<typeof loadAttachments>>;

export function uniqueAttachments(attachments: Attachment[]): Attachment[] {
  const seen = new Set<string>();
  return attachments.filter(({ path, name }) => {
    const key = path ?? name;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
