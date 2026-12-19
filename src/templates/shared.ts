import type { Source } from "../archive/types.ts";
import { english } from "../client/labels.ts";
import type { Label } from "../client/labels.ts";
import { escapeHtml as h } from "./html.ts";

export const publicPath = (base: URL, path = "/") => base.pathname + path.replace(/^\//, "");
export const label = (key: Label) => `<span data-i18n="${key}">${english[key]}</span>`;

export const sourceName = (source: Source) => source === "chatgpt" ? "ChatGPT" : "Codex";

export function date(iso: string | undefined, detailed = false) {
  return iso ? `<time datetime="${h(iso)}">${h(detailed ? iso.slice(0, 16).replace("T", " ") + " UTC" : iso.slice(0, 10))}</time>` : "";
}
