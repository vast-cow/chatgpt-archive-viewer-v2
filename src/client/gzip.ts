export function decodeGzip(response: Response): Response {
  if (!response.body) throw new Error("Missing gzip response body");
  return new Response(response.body.pipeThrough(new DecompressionStream("gzip")));
}
