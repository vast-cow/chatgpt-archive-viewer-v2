import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzip } from "node:zlib";
import { promisify } from "node:util";
import { site, siteBase } from "../../site.config.ts";

const directory = fileURLToPath(new URL("../../dist/", import.meta.url));
const preview = new URL(site.previewUrl);
const basePath = siteBase().pathname;
const compress = promisify(gzip);
const mediaTypes: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
};

function fileFor(path: string) {
  if (!path.startsWith(basePath)) return;
  let segments: string[];
  try {
    segments = path.slice(basePath.length).split("/").map(decodeURIComponent);
  } catch {
    return;
  }
  if (segments.some((segment) => segment === "." || segment === ".." || /[\/\\\0]/.test(segment))) return;
  if (segments.length === 1 && !segments[0]) return "index.html";
  return segments.join("/");
}

async function respond(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { Allow: "GET, HEAD" }).end();
    return;
  }
  const path = (request.url ?? "/").split("?", 1)[0];
  let file = fileFor(path);
  response.setHeader("X-Content-Type-Options", "nosniff");
  if (file?.startsWith("attachments/")) {
    const target = join(directory, file);
    const info = await stat(target).catch(() => undefined);
    if (!info?.isFile() || !/^attachments\/[a-f\d]{64}\.(?:png|jpg|gif|webp|avif|bin)$/.test(file)) {
      response.writeHead(404).end();
      return;
    }
    const extension = extname(file);
    response.setHeader("Content-Type", mediaTypes[extension] ?? "application/octet-stream");
    response.setHeader("Content-Length", info.size);
    response.setHeader("Cache-Control", "private, max-age=31536000, immutable");
    if (extension === ".bin") response.setHeader("Content-Disposition", "attachment");
    if (request.method === "HEAD") response.end();
    else await pipeline(createReadStream(target), response);
    return;
  }
  let contents = file ? await readFile(join(directory, file)).catch((error: NodeJS.ErrnoException) => {
    if (["ENOENT", "ENOTDIR", "EISDIR"].includes(error.code ?? "")) return;
    throw error;
  }) : undefined;
  if (!contents) {
    response.statusCode = 404;
    file = "404.html";
    contents = await readFile(join(directory, file));
  }
  const extension = extname(file!);
  const font = extension === ".woff2";
  response.setHeader("Content-Type", mediaTypes[extension] ?? "application/octet-stream");
  response.setHeader("Vary", "Accept-Encoding");
  const immutable = /^(?:search\/(?:recent|title|text|code|details)-[a-f0-9]{16}|list\/[a-f0-9]{16}\/[1-9]\d*-[1-9]\d*)\.json$/.test(file!);
  response.setHeader("Cache-Control", immutable ? "public, max-age=31536000, immutable" : font ? "public, max-age=86400" : "no-cache");
  if (!font && contents.byteLength > 512 && /(?:^|,\s*)gzip(?:\s*;\s*q=(?!0(?:\.0*)?(?:\s*,|$))[\d.]+)?(?:\s*,|$)/i.test(request.headers["accept-encoding"] ?? "")) {
    contents = await compress(contents);
    response.setHeader("Content-Encoding", "gzip");
  }
  response.setHeader("Content-Length", contents.byteLength);
  response.end(request.method === "HEAD" ? undefined : contents);
}

const server = createServer((request, response) => {
  void respond(request, response).catch((error: unknown) => {
    console.error(error);
    if (!response.headersSent) response.writeHead(500);
    response.end();
  });
});
server.listen(Number(preview.port) || 4173, "127.0.0.1", () => {
  console.log(`Preview at ${new URL(basePath, preview).href}`);
});
