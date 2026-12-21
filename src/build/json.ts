import { writeFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";

export interface CompressedJson {
  gzip: Buffer;
  jsonBytes: number;
}

export function compressJson(json: string): CompressedJson {
  const bytes = Buffer.from(json);
  return { gzip: gzipSync(bytes, { level: 9 }), jsonBytes: bytes.length };
}

export type WriteJson = (path: string, contents: string | CompressedJson) => Promise<void>;

export function createJsonWriter(signal?: AbortSignal) {
  const sizes = { json: 0, gzip: 0 };
  const write: WriteJson = async (path, contents) => {
    signal?.throwIfAborted();
    const { gzip, jsonBytes } = typeof contents === "string" ? compressJson(contents) : contents;
    await writeFile(path, gzip);
    sizes.json += jsonBytes;
    sizes.gzip += gzip.length;
  };
  return { write, sizes };
}
