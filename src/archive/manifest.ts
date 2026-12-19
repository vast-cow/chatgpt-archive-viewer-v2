import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

interface LogicalFile { files: string[] }

export async function openArchive(directory: string) {
  const root = await realpath(directory);
  async function locate(name: string) {
    if (typeof name !== "string" || !name || /[\\\0]/.test(name) ||
        isAbsolute(name) || name.split("/").some((part) => part === ".." || part === "." || !part)) {
      throw new Error("Invalid archive file path.");
    }
    const path = await realpath(resolve(root, name));
    const rel = relative(root, path);
    if (!rel || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) {
      throw new Error("Archive file resolves outside the archive directory.");
    }
    return path;
  }
  async function read(name: string): Promise<unknown> {
    try {
      return JSON.parse(await readFile(await locate(name), "utf8"));
    } catch (error) {
      throw new Error(`Could not read archive JSON ${name}.`, { cause: error });
    }
  }
  const manifest = await read("export_manifest.json") as {
    logical_files?: Record<string, LogicalFile>;
  } | null;
  const logical = manifest?.logical_files;
  if (!logical || typeof logical !== "object" || Array.isArray(logical)) {
    throw new Error("Missing logical_files in export_manifest.json.");
  }
  function files(name: string): string[] {
    if (!Object.hasOwn(logical!, name)) return [];
    const paths = logical![name]?.files;
    if (!Array.isArray(paths) || paths.some((path) => typeof path !== "string") ||
        new Set(paths).size !== paths.length) {
      throw new Error(`Invalid manifest entry for ${name}.`);
    }
    return paths;
  }
  if (!files("conversations.json").length && !files("codex.json").length) {
    throw new Error("The export manifest lists no conversation files.");
  }
  const assetPaths = new Map<string, string>();
  for (const key of Object.keys(logical)) {
    if (!/^(?:file[-_]|.*\.(?:dat|png|jpe?g|webp|gif|avif)$)/i.test(key)) continue;
    const paths = files(key);
    if (paths.length === 1) assetPaths.set(key, paths[0]);
    for (const path of paths) assetPaths.set(path, path);
  }
  return { locate, read, files, assetPaths };
}

export type Archive = Awaited<ReturnType<typeof openArchive>>;

export async function readRecords(archive: Archive, file: string): Promise<unknown[]> {
  const records = await archive.read(file);
  if (!Array.isArray(records)) throw new Error(`Expected an array in ${file}.`);
  return records;
}
