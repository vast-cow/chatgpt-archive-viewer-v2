import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, open } from "node:fs/promises";
import { join } from "node:path";
import type { Archive } from "../archive/manifest.ts";
import type { Attachment, Conversation } from "../archive/types.ts";

export interface PublishedAttachment {
  name: string;
  file?: string;
  image?: boolean;
}

export async function resolveAttachments(
  conversation: Conversation, publish: (attachment: Attachment) => Promise<PublishedAttachment>,
) {
  const resolved: PublishedAttachment[][] = [];
  for (const message of conversation.messages) {
    const entries: PublishedAttachment[] = [];
    for (const attachment of message.attachments) entries.push(await publish(attachment));
    resolved.push(entries);
  }
  return resolved;
}

function imageExtension(bytes: Buffer): string | undefined {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "png";
  if (bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return "jpg";
  if (["GIF87a", "GIF89a"].includes(bytes.toString("ascii", 0, 6))) return "gif";
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "webp";
  if (bytes.toString("ascii", 4, 12) === "ftypavif") return "avif";
}

export function publishAttachments(directory: string, signal: AbortSignal) {
  const published = new Set<string>();
  async function publish(located: string): Promise<PublishedAttachment> {
    const handle = await open(located, "r");
    let ext: string | undefined;
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) return { name: "" };
      const signature = Buffer.alloc(16);
      await handle.read(signature, 0, signature.length, 0);
      ext = imageExtension(signature);
    } finally {
      await handle.close();
    }
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(located)) {
      signal.throwIfAborted();
      hash.update(chunk);
    }
    const file = hash.digest("hex") + "." + (ext ?? "bin");
    if (!published.has(file)) {
      signal.throwIfAborted();
      await copyFile(located, join(directory, file));
      published.add(file);
    }
    return { name: "", file, image: Boolean(ext) };
  }
  return (archive: Archive) => {
    const paths = new Map<string, PublishedAttachment>();
    return async ({ name, path }: Attachment): Promise<PublishedAttachment> => {
      signal.throwIfAborted();
      if (!path) return { name };
      let entry = paths.get(path);
      if (!entry) {
        entry = await archive.locate(path).then(publish).catch((error: unknown) => {
          if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return { name: "" };
          throw error;
        });
        paths.set(path, entry);
      }
      return { ...entry, name };
    };
  };
}
