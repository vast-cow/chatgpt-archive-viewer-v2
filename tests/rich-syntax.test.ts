import assert from "node:assert/strict";
import { test } from "node:test";
import type { Nodes } from "mdast";
import { parseAssistant } from "../src/rich/syntax.ts";

function* walk(node: Nodes): Generator<Nodes> {
  yield node;
  if ("children" in node) for (const child of node.children) yield* walk(child);
  if (node.type === "chatControl") for (const child of node.fallback) yield* walk(child);
}

test("parses nested layout and template branches across blank lines", () => {
  for (const [indent, newline] of [["  ", "\n"], ["   ", "\r\n"], ["\t", "\n"], ["\t", "\r\n"]]) {
    const input = [
      "<grid columns={2}>",
      indent + "<grid-item>",
      indent.repeat(2) + "<box>",
      indent.repeat(3) + "### Heading",
      "",
      indent.repeat(3) + "{#if true}",
      indent.repeat(4) + "<badge>**Shown**</badge>",
      indent.repeat(3) + "{:else}",
      indent.repeat(4) + "<badge>Hidden</badge>",
      indent.repeat(3) + "{/if}",
      indent.repeat(2) + "</box>",
      indent + "</grid-item>",
      "</grid>",
    ].join(newline);
    const tree = parseAssistant(input);
    const [grid] = tree.children;
    assert.equal(grid.type, "chatTag");
    assert.equal(grid.source, input);
    const [item, box, heading, headingText, branch] = [...walk(grid)].slice(1);
    assert.deepEqual([item.type, box.type, heading.type, branch.type], ["chatTag", "chatTag", "heading", "chatControl"]);
    assert.equal(headingText.type, "text");
    assert.ok(branch.type === "chatControl" && [...walk(branch)].some((node) => node.type === "strong"));
    assert.ok(branch.type === "chatControl" && branch.fallback.length);
  }
});

test("keeps Markdown structures and reserves code, math, and escaped notation", () => {
  const tree = parseAssistant([
    "<box>",
    "  ### Heading with <badge>status</badge>",
    "",
    "  > A [link](https://example.test) and **<Link>bold link</Link>**.",
    "",
    "  - first",
    "  - next",
    "",
    "  | A | B |",
    "  | - | - |",
    "  | <badge>cell</badge> | entry |",
    "",
    "      <AppBlock><script>inert()</script></AppBlock>",
    "",
    "  ```html",
    "  </box><AppBlock>inert</AppBlock>",
    "  ```",
    "",
    "  `</box><Cite/>` \\(</box>{value}\\) \\<Cite/> \\citeunused",
    "  <CodeBlock language='html'><AppBlock>also inert</AppBlock></CodeBlock>",
    "</box>",
    "",
    "Still visible.",
  ].join("\n"));
  const nodes = [...walk(tree)];
  for (const type of ["heading", "blockquote", "link", "strong", "list", "table", "code", "inlineCode", "blogMath"]) {
    assert.ok(nodes.some((node) => node.type === type), type);
  }
  assert.deepEqual(nodes.flatMap((node) => node.type === "chatTag" ? [node.name] : []),
    ["box", "badge", "Link", "badge", "CodeBlock"]);
  assert.ok(nodes.some((node) => node.type === "chatTag" && node.raw === "<AppBlock>also inert</AppBlock>"));
  assert.ok(nodes.some((node) => node.type === "text" && node.value === "Still visible."));
  assert.equal(nodes.filter((node) => node.type === "code").length, 2);
});

test("recovers after malformed markup and limits recursive parsing", () => {
  const tree = parseAssistant([
    "<UnknownLabel>",
    "<card>",
    "{@body const malformed =",
    "",
    "### Following heading",
    "",
    "<AppBlock>\n<script>working()</script>\n</AppBlock>",
    "",
    "<box>".repeat(160) + "deep" + "</box>".repeat(160),
    "",
    "**Final text**",
  ].join("\n"));
  const nodes = [...walk(tree)];
  assert.ok(nodes.some((node) => node.type === "chatTag" && node.name === "card" && node.incomplete));
  assert.ok(nodes.some((node) => node.type === "chatTag" && node.name === "AppBlock" && node.raw?.includes("<script>")));
  assert.ok(nodes.some((node) => node.type === "heading"));
  assert.ok(nodes.some((node) => node.type === "text" && node.value === "Final text"));
});


test("keeps a closing tag inside a multiline CRLF code span", () => {
  const tree = parseAssistant("<box>\r\n  `example\r\n  </box>`\r\n  <caption>After the example</caption>\r\n</box>");
  const nodes = [...walk(tree)];
  assert.ok(nodes.some((node) => node.type === "inlineCode" && node.value.includes("</box>")));
  assert.deepEqual(nodes.flatMap((node) => node.type === "chatTag" ? [node.name] : []), ["box", "caption"]);
});

test("excludes outdented raw code from layout indentation and preserves the code", () => {
  const tree = parseAssistant([
    "<grid columns={2}>",
    "    <grid-item>",
    "        <box>",
    "            ### Code example",
    "",
    "            <CodeBlock language='python'>",
    "if enabled:",
    "    print(enabled)",
    "            </CodeBlock>",
    "            <caption>Still in the panel</caption>",
    "        </box>",
    "    </grid-item>",
    "</grid>",
  ].join("\n"));
  const tags = [...walk(tree)].filter((node) => node.type === "chatTag");
  assert.deepEqual(tags.map(({ name }) => name), ["grid", "grid-item", "box", "CodeBlock", "caption"]);
  assert.equal(tags[3].raw?.split("\n").slice(1, 3).join("\n"), "if enabled:\n    print(enabled)");
});

test("prefers an indented code example after an inline introduction", () => {
  const tree = parseAssistant("<box>Example:\n\n    <AppBlock>sample</AppBlock>\n</box>");
  const nodes = [...walk(tree)];
  assert.ok(nodes.some((node) => node.type === "code" && node.value === "<AppBlock>sample</AppBlock>"));
  assert.deepEqual(nodes.flatMap((node) => node.type === "chatTag" ? [node.name] : []), ["box"]);
});
