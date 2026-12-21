import { define, evaluate } from "./expression.ts";
import type { RichExpression, RichNode, RichTag } from "./parser.ts";
import { literal } from "./values.ts";

export type TemplateNode = Exclude<RichNode, RichTag> | TemplateTag | Branch;
export type TemplateTag = Omit<RichTag, "children"> & { children: TemplateNode[] };
type Branch =
  | { type: "each"; directive: RichExpression; children: TemplateNode[] }
  | { type: "if"; directive: RichExpression; children: TemplateNode[]; fallback: TemplateNode[] };

export function structure(nodes: RichNode[]): TemplateNode[] {
  let output: TemplateNode[] = [];
  const stack: { parent: TemplateNode[]; branch: Branch }[] = [];
  for (const node of nodes) {
    if (node.type === "tag") {
      output.push({ ...node, children: structure(node.children) });
      continue;
    }
    if (node.type !== "expression") {
      output.push(node);
      continue;
    }
    const frame = stack.at(-1);
    if (node.name === "if" || node.name === "each") {
      if (stack.length >= 64) continue;
      const branch: Branch = node.name === "each" ? { type: "each", directive: node, children: [] } :
        { type: "if", directive: node, children: [], fallback: [] };
      stack.push({ parent: output, branch });
      output.push(branch);
      output = branch.children;
    } else if (node.name === "else" && frame?.branch.type === "if") {
      output = frame.branch.fallback;
    } else if (frame && node.name === "/" + frame.branch.type) {
      output = frame.parent;
      stack.pop();
    } else if (node.name === "value" || node.name === "body") output.push(node);
  }
  for (const { branch } of stack) branch.directive.failed = true;
  return output.length && !stack.length ? output : stack[0]?.parent ?? output;
}

export function eachPattern(source: string) {
  const match = /^(?<expression>[\s\S]+)\s+as\s+(?<name>[a-z_$][\w$]*)(?:\s*,\s*(?<index>[a-z_$][\w$]*))?\s*$/i.exec(source);
  return match?.groups as { expression: string; name: string; index?: string } | undefined;
}

export function attributesOf(tag: Pick<RichTag, "attributes" | "resolved">) {
  return tag.resolved ?? Object.fromEntries(Object.entries(tag.attributes).map(([key, value]) => [key, literal(value)]));
}

export function materialize(nodes: TemplateNode[]): RichNode[] {
  let remaining = 12_000;
  function visit(children: TemplateNode[], scope: Map<string, unknown>): RichNode[] {
    const result: RichNode[] = [];
    for (const node of children) {
      if (--remaining < 0) break;
      switch (node.type) {
        case "text":
        case "token":
          result.push(node);
          break;
        case "tag": {
          const resolved = Object.fromEntries(Object.entries(node.attributes).map(([key, value]) => {
            try { return [key, typeof value === "object" ? evaluate(value.expression, scope) : value]; }
            catch { return [key, undefined]; }
          }));
          result.push({ ...node, resolved, children: visit(node.children, new Map(scope)) });
          break;
        }
        case "expression":
          try {
            if (node.name === "body") define(node.expression, scope);
            else result.push({ ...node, result: evaluate(node.expression, scope) });
          } catch { result.push({ ...node, failed: true }); }
          break;
        case "if":
        case "each": {
          try {
            if (node.directive.failed) throw new SyntaxError("Incomplete control block");
            if (node.type === "if") {
              result.push(...visit(evaluate(node.directive.expression, scope) ? node.children : node.fallback, new Map(scope)));
            } else {
              const binding = eachPattern(node.directive.expression);
              const values = binding && evaluate(binding.expression, scope);
              if (!binding || !Array.isArray(values)) throw new SyntaxError("Expected an array in each block");
              values.slice(0, 500).forEach((value, index) => {
                const iterator = new Map(scope).set(binding.name, value);
                if (binding.index) iterator.set(binding.index, index);
                result.push(...visit(node.children, iterator));
              });
            }
          } catch {
            result.push({ ...node.directive, failed: true }, ...visit(node.children, new Map(scope)));
          }
          break;
        }
      }
    }
    return result;
  }
  return visit(nodes, new Map());
}
