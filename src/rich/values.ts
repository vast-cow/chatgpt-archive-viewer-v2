import type { Attribute } from "./markup.ts";

export type Data = string | number | boolean | null | Data[] | { [key: string]: Data };

export function decodeString(source: string): string {
  const escapes: Record<string, string> = {
    n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", "0": "\0",
  };
  return source.replace(/\\(?:u([\da-f]{4})|x([\da-f]{2})|\r?\n|([\s\S]))/gi, (full, unicode, hex, char) =>
    unicode || hex ? String.fromCharCode(parseInt(unicode ?? hex, 16)) :
      char === undefined ? "" : escapes[char] ?? char);
}

export class ValueReader {
  source: string;
  cursor = 0;
  depth = 0;

  constructor(source: string) { this.source = source; }

  match(pattern: RegExp) {
    this.cursor += /^\s*/.exec(this.source.slice(this.cursor))![0].length;
    const found = pattern.exec(this.source.slice(this.cursor));
    if (found?.index === 0) {
      this.cursor += found[0].length;
      return found[0];
    }
  }

  take(value: string) {
    this.match(/^\s+/);
    if (!this.source.startsWith(value, this.cursor)) return false;
    this.cursor += value.length;
    return true;
  }

  expect(value: string) {
    if (!this.take(value)) throw new SyntaxError(`Expected ${value}`);
  }

  value(): Data {
    if (++this.depth > 64) throw new SyntaxError("Rich attribute nesting is too deep");
    try {
      if (this.take("[")) return this.collection("]", () => this.value());
      if (this.take("{")) return Object.fromEntries(this.collection("}", () => {
        const key = this.string() ?? this.match(/^[a-z_$][\w$-]*/i) ?? this.match(/^\d+/);
        if (key === undefined) throw new SyntaxError("Expected an object key");
        this.expect(":");
        return [key, this.value()] as const;
      }));
      const string = this.string();
      if (string !== undefined) return string;
      const number = this.match(/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/i);
      if (number !== undefined && Number.isFinite(Number(number))) return Number(number);
      const keyword = this.match(/^(?:true|false|null)\b/);
      if (keyword === "true") return true;
      if (keyword === "false") return false;
      if (keyword === "null") return null;
      throw new SyntaxError("Expected a literal value");
    } finally { this.depth--; }
  }

  string() {
    const raw = this.match(/^(?:"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*')/);
    if (raw !== undefined) return decodeString(raw.slice(1, -1));
  }

  collection<T>(end: string, next: () => T) {
    const values: T[] = [];
    while (!this.take(end)) {
      values.push(next());
      if (this.take(end)) break;
      this.expect(",");
    }
    return values;
  }

  done() {
    this.match(/^\s+/);
    return this.cursor === this.source.length;
  }
}

export function literal(attribute: Attribute | undefined): Data | undefined {
  if (!attribute || typeof attribute !== "object") return attribute;
  try {
    const reader = new ValueReader(attribute.expression);
    const value = reader.value();
    return reader.done() ? value : undefined;
  } catch { return undefined; }
}

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
