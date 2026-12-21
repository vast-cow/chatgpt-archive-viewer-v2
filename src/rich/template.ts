import type { ChatTag } from "./syntax.ts";
import { literal } from "./values.ts";

export function eachPattern(source: string) {
  const match = /^(?<expression>[\s\S]+)\s+as\s+(?<name>[a-z_$][\w$]*)(?:\s*,\s*(?<index>[a-z_$][\w$]*))?\s*$/i.exec(source);
  return match?.groups as { expression: string; name: string; index?: string } | undefined;
}

export function attributesOf(tag: Pick<ChatTag, "attributes" | "resolved">) {
  return tag.resolved ?? Object.fromEntries(Object.entries(tag.attributes).map(([key, value]) => [key, literal(value)]));
}
