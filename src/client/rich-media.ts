import { webUrl } from "../rich/references.ts";

const image = document.querySelector("img")!;
const missing = document.querySelector("p")!;

try {
  const data = JSON.parse(decodeURIComponent(location.hash.slice(1))) as { url?: unknown; alt?: unknown; unavailable?: unknown };
  const src = webUrl(data.url);
  if (typeof data.alt === "string") image.alt = data.alt;
  if (typeof data.unavailable === "string") missing.textContent = data.unavailable;
  if (src) {
    image.addEventListener("load", () => { image.hidden = false; missing.hidden = true; });
    image.src = src;
  }
} catch { /* The fallback remains visible for invalid media references. */ }
