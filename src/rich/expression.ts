import { decodeString, ValueReader } from "./values.ts";

type Scope = ReadonlyMap<string, unknown>;
type Expression = (scope: Scope) => unknown;

const operators = [
  ["??", "||"], ["&&"], ["===", "!==", "==", "!="], ["<=", ">=", "<", ">"], ["+", "-"], ["*", "/", "%"], ["**"],
];
const operator = /^(?:\?\?|\|\||&&|===|!==|==|!=|<=|>=|[<>+\-/%]|\*\*?)/;

const functions = new Map<string, unknown>([
  ["Number", (v: unknown) => Number(v)],
  ["String", (v: unknown) => String(v)],
  ["Boolean", (v: unknown) => Boolean(v)],
  ["parseFloat", (v: unknown) => parseFloat(String(v))],
  ["parseInt", (v: unknown, base?: number) => parseInt(String(v), base)],
  ["Math", Object.fromEntries((["abs", "ceil", "floor", "round", "trunc", "min", "max", "pow", "sqrt", "log",
    "log2", "log10", "exp", "sin", "cos", "tan", "atan2", "hypot", "sign", "PI", "E"] as const)
    .map((key) => [key, Math[key]]))],
]);

function at(value: unknown, key: unknown): unknown {
  if (typeof key !== "number" && typeof key !== "string") return undefined;
  if (["constructor", "prototype", "__proto__"].includes(String(key))) return undefined;
  if ((typeof value === "string" || Array.isArray(value)) && key === "length") return value.length;
  if (typeof value === "number" && key === "toFixed") return (digits = 0) => value.toFixed(Math.min(20, Math.max(0, Number(digits))));
  if (typeof value === "number" && key === "toPrecision") return (digits = 1) => value.toPrecision(Math.min(21, Math.max(1, Number(digits))));
  if (typeof value === "string" && key === "toUpperCase") return () => value.toUpperCase();
  if (typeof value === "string" && key === "toLowerCase") return () => value.toLowerCase();
  if ((typeof value === "object" && value !== null || typeof value === "string") && Object.hasOwn(Object(value), key)) {
    return (value as Record<string, unknown>)[key];
  }
}

function boundedText(parts: string[]) {
  if (parts.reduce((length, part) => length + part.length, 0) > 100_000) {
    throw new RangeError("Build-time expression text is too long");
  }
  return parts.join("");
}

function binary(op: string, left: Expression, right: Expression): Expression {
  return (scope) => {
    const a = left(scope);
    if (op === "&&") return a && right(scope);
    if (op === "||") return a || right(scope);
    if (op === "??") return a ?? right(scope);
    const b = right(scope);
    switch (op) {
      case "===": return a === b;
      case "!==": return a !== b;
      // Match the exported operators, including JavaScript's coercive comparisons.
      case "==": return a == b;
      case "!=": return a != b;
      case "<": return typeof a === "string" && typeof b === "string" ? a < b : Number(a) < Number(b);
      case "<=": return typeof a === "string" && typeof b === "string" ? a <= b : Number(a) <= Number(b);
      case ">": return typeof a === "string" && typeof b === "string" ? a > b : Number(a) > Number(b);
      case ">=": return typeof a === "string" && typeof b === "string" ? a >= b : Number(a) >= Number(b);
      case "+": return typeof a === "string" || typeof b === "string" ? boundedText([String(a), String(b)]) : Number(a) + Number(b);
      case "-": return Number(a) - Number(b);
      case "*": return Number(a) * Number(b);
      case "/": return Number(a) / Number(b);
      case "%": return Number(a) % Number(b);
      case "**": return Number(a) ** Number(b);
      default: return undefined;
    }
  };
}

class ExpressionReader extends ValueReader {
  identifier() { return this.match(/^[a-z_$][\w$]*/i); }

  expression(): Expression {
    if (++this.depth > 64) throw new SyntaxError("Rich expression nesting is too deep");
    try {
      const condition = this.infix(0);
      if (!this.take("?")) return condition;
      const yes = this.expression();
      this.expect(":");
      const no = this.expression();
      return (scope) => condition(scope) ? yes(scope) : no(scope);
    } finally { this.depth--; }
  }

  infix(min: number): Expression {
    if (++this.depth > 64) throw new SyntaxError("Rich expression nesting is too deep");
    try {
      let left = this.unary();
      for (let steps = 0; steps < 256; steps++) {
        const before = this.cursor;
        const op = this.match(operator);
        const rank = op ? operators.findIndex((level) => level.includes(op)) : -1;
        if (!op || rank < min) {
          this.cursor = before;
          return left;
        }
        left = binary(op, left, this.infix(rank + (op === "**" ? 0 : 1)));
      }
      throw new SyntaxError("Rich expression has too many operators");
    } finally { this.depth--; }
  }

  unary(): Expression {
    const unary = this.match(/^[!+-](?!=)/);
    if (unary) {
      if (++this.depth > 64) throw new SyntaxError("Rich expression nesting is too deep");
      try {
        const value = this.unary();
        return (scope) => unary === "!" ? !value(scope) : unary === "-" ? -Number(value(scope)) : Number(value(scope));
      } finally { this.depth--; }
    }
    let value = this.primary();
    for (let steps = 0; steps < 64; steps++) {
      const before = value;
      if (this.take(".")) {
        const key = this.identifier();
        if (!key) throw new SyntaxError("Expected property name");
        value = (scope) => at(before(scope), key);
      } else if (this.take("[")) {
        const key = this.expression();
        this.expect("]");
        value = (scope) => at(before(scope), key(scope));
      } else if (this.take("(")) {
        const args = this.collection(")", () => this.expression());
        value = (scope) => {
          const fn = before(scope);
          if (typeof fn !== "function") throw new SyntaxError("Unsupported function in build-time expression");
          return fn(...args.map((item) => item(scope)));
        };
      } else return value;
    }
    throw new SyntaxError("Rich expression has too many property accesses");
  }

  primary(): Expression {
    if (this.take("(")) {
      const value = this.expression();
      this.expect(")");
      return value;
    }
    if (this.take("[")) {
      const values = this.collection("]", () => this.expression());
      return (scope) => values.map((value) => value(scope));
    }
    if (this.take("{")) {
      const values = this.collection("}", () => {
        const key = this.string() ?? this.identifier() ?? this.match(/^\d+/);
        if (key === undefined) throw new SyntaxError("Expected an object key");
        const value = this.take(":") ? this.expression() : (scope: Scope) => scope.get(key);
        return [key, value] as const;
      });
      return (scope) => Object.fromEntries(values.map(([key, value]) => [key, value(scope)]));
    }
    if (this.match(/^String\s*\.\s*raw\s*`/)) return this.template(true);
    if (this.take("`")) return this.template(false);
    const string = this.string();
    if (string !== undefined) return () => string;
    const number = this.match(/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/i);
    if (number !== undefined) return () => Number(number);
    const name = this.identifier();
    if (name === "true") return () => true;
    if (name === "false") return () => false;
    if (name === "null") return () => null;
    if (name === "undefined") return () => undefined;
    if (name) return (scope) => {
      if (scope.has(name)) return scope.get(name);
      if (functions.has(name)) return functions.get(name);
      throw new SyntaxError("Unknown name in build-time expression");
    };
    throw new SyntaxError("Expected a build-time expression");
  }

  template(raw: boolean): Expression {
    const parts: (string | Expression)[] = [];
    let start = this.cursor;
    while (this.cursor < this.source.length) {
      const i = this.cursor++;
      const char = this.source[i];
      if (char === "\\") this.cursor++;
      else if (char === "`" || this.source.startsWith("${", i)) {
        const segment = this.source.slice(start, i);
        parts.push(raw ? segment : decodeString(segment));
        if (char === "`") return (scope) => boundedText(parts.map((part) => typeof part === "string" ? part : String(part(scope))));
        this.cursor++;
        parts.push(this.expression());
        this.expect("}");
        start = this.cursor;
      }
    }
    throw new SyntaxError("Unclosed template literal");
  }
}

export function evaluate(source: string, scope: Scope): unknown {
  if (source.length > 100_000) throw new SyntaxError("Rich expression is too long");
  const reader = new ExpressionReader(source);
  const expression = reader.expression();
  if (!reader.done()) throw new SyntaxError("Unsupported trailing syntax in build-time expression");
  return expression(scope);
}

export function define(source: string, scope: Map<string, unknown>) {
  if (source.length > 100_000) throw new SyntaxError("Rich declaration is too long");
  const reader = new ExpressionReader(source);
  while (!reader.done()) {
    if (!reader.match(/^(?:const|let|var)\b/)) throw new SyntaxError("Expected a variable declaration");
    do {
      const name = reader.identifier();
      if (!name) throw new SyntaxError("Expected a variable name");
      reader.expect("=");
      scope.set(name, reader.expression()(scope));
    } while (reader.take(","));
    if (!reader.done()) reader.expect(";");
  }
}
