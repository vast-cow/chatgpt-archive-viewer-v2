import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzip } from "node:zlib";
import { promisify } from "node:util";
import { site, siteBase } from "../../site.config.ts";
import { attachmentPath, cacheControlFor, headersFile, noStore, revalidate } from "./cache-policy.ts";

const directory = fileURLToPath(new URL("../../dist/", import.meta.url));
const index = await stat(join(directory, "index.html")).catch(() => undefined);
if (!index?.isFile()) {
  console.error('No build found. Run "npm run build" first.');
  process.exit(1);
}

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
  const file = segments.join("/").replace(/\/{2,}/g, "/").replace(/^\//, "");
  if (file === headersFile) return;
  return file || "index.html";
}

function sendNotModified(request: IncomingMessage, response: ServerResponse, hash?: string): boolean {
  const tag = hash && `"${hash}"`;
  if (tag) response.setHeader("ETag", `W/${tag}`);
  const condition = request.headers["if-none-match"]?.trim() ?? "";
  const candidates = condition.matchAll(/(?:^|,)\s*(?:W\/)?("[^"]*")\s*(?=,|$)/g);
  if (condition !== "*" && (!tag || ![...candidates].some(([, value]) => value === tag))) return false;
  response.writeHead(304).end();
  return true;
}

async function respond(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { Allow: "GET, HEAD" }).end();
    return;
  }
  const path = (request.url ?? "/").split("?", 1)[0];
  let file = fileFor(path);
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Cache-Control", revalidate);
  if (file?.startsWith("attachments/")) {
    const attachment = attachmentPath.exec(file);
    const target = join(directory, file);
    const info = attachment && await stat(target).catch(() => undefined);
    if (!attachment || !info?.isFile()) {
      response.writeHead(404).end();
      return;
    }
    const extension = extname(file);
    const cacheControl = cacheControlFor(file);
    response.setHeader("Cache-Control", cacheControl);
    if (sendNotModified(request, response, cacheControl === noStore ? undefined : attachment[1])) return;
    response.setHeader("Content-Type", mediaTypes[extension] ?? "application/octet-stream");
    response.setHeader("Content-Length", info.size);
    if (extension === ".bin") response.setHeader("Content-Disposition", "attachment");
    if (request.method === "HEAD") response.end();
    else await pipeline(createReadStream(target), response);
    return;
  }
  let contents = file ? await readFile(join(directory, file)).catch((error: NodeJS.ErrnoException) => {
    if (["ENOENT", "ENOTDIR", "EISDIR"].includes(error.code ?? "")) return;
    throw error;
  }) : undefined;
  response.setHeader("Vary", "Accept-Encoding");
  if (file && contents) {
    response.setHeader("Cache-Control", cacheControlFor(file));
    if (sendNotModified(request, response, createHash("sha256").update(contents).digest("hex"))) return;
  } else {
    response.statusCode = 404;
    file = "404.html";
    contents = await readFile(join(directory, file));
  }
  const extension = extname(file);
  const font = extension === ".woff2";
  response.setHeader("Content-Type", mediaTypes[extension] ?? "application/octet-stream");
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
    if (!response.headersSent) {
      response.removeHeader("ETag");
      response.writeHead(500, { "Cache-Control": revalidate });
    }
    response.end();
  });
});
server.listen(Number(preview.port) || 4173, "127.0.0.1", () => {
  console.log(`Preview at ${new URL(basePath, preview).href}`);
});
