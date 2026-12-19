import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { createRenderers } from "../src/markdown/renderers.ts";

async function renderFixture(t: TestContext) {
  const cache = await mkdtemp(join(tmpdir(), "blog-mermaid-test-"));
  t.after(() => rm(cache, { force: true, recursive: true }));
  const renderers = await createRenderers(cache, "13.0.0");
  t.after(() => renderers.dispose());
  return { cache, render: renderers.diagram };
}

test("cached Mermaid SVGs get their own IDs and stylesheet scopes when inserted", async (t) => {
  const { cache, render } = await renderFixture(t);
  const source = [
    "flowchart TD", "accTitle: Cache test", "accDescr: A grouped flowchart",
    "subgraph Group", "A --> B", "end",
  ].join("\n");
  const oldSettings = { securityLevel: "strict", fontFamily: "system-ui, sans-serif" };
  const oldHash = createHash("sha256").update(JSON.stringify({
    kind: "mermaid", source, settings: oldSettings, version: "13.0.0",
  })).digest("hex");
  await writeFile(join(cache, oldHash + ".html"), "<svg/>");
  const first = await render(source, "mermaid-diagram-1");
  const files = await readdir(cache);
  assert.equal(files.length, 2);
  const file = join(cache, files.find((name) => name !== oldHash + ".html")!);
  await utimes(file, 1, 1);
  const second = await render(source, "mermaid-diagram-2");
  assert.deepEqual(await readdir(cache), files);
  assert.equal((await stat(file)).mtimeMs, 1000);
  assert.match(await readFile(file, "utf8"), /data-p="blog-rendered-diagram"/);

  for (const [index, svg] of [first, second].entries()) {
    const id = `mermaid-diagram-${index + 1}`;
    assert.equal((svg.match(/<svg\b/g) ?? []).length, 1);
    assert.ok(svg.includes(`data-p="${id}"`));
    assert.deepEqual([...svg.matchAll(/svg\[data-p=([^\]]+)\]/g)].map((match) => match[1]), [id, id]);
    for (const [reference, label] of [["labelledby", "title"], ["describedby", "desc"]]) {
      const target = svg.match(new RegExp(`aria-${reference}="([^"]+)"`))?.[1];
      assert.ok(target?.startsWith(id));
      assert.ok(svg.includes(`<${label} id="${target}">`));
    }
  }
  assert.equal(first.replaceAll("mermaid-diagram-1", "mermaid-diagram-2"), second);
});

test("the site palette retains Mermaid's light fallbacks and embeds a dark theme in each SVG", async (t) => {
  const { render } = await renderFixture(t);
  const diagrams = [
    ["flowchart TD\nsubgraph Group\nA --> B\nend", /var\(--mermaid-fill-0,#fdf4ff\)/],
    ["sequenceDiagram\nA->>B: Hello\nNote over A,B: Note", /var\(--mermaid-noteBkgColor,#fff5ad\)/],
    ["classDiagram\nAnimal <|-- Dog", /var\(--mermaid-border-0,#e879f9\)/],
    ["stateDiagram-v2\n[*] --> Open\nOpen --> [*]", /var\(--mermaid-mainBkg,#f0f1fe\)/],
    ['pie\n"First" : 10\n"Second" : 20', /var\(--mermaid-border-1,#2dd4bf\)/],
    ["gantt\ndateFormat YYYY-MM-DD\nsection Plan\nFirst: a, 2026-01-01, 2d", /var\(--mermaid-gridColor,lightgrey\)/],
  ] as const;
  for (const [index, [source, fallback]] of diagrams.entries()) {
    const svg = await render(source, `mermaid-diagram-${index + 1}`);
    assert.match(svg, /<svg data-mermaid-palette="site"/);
    assert.match(svg, /@media \(prefers-color-scheme:dark\)/);
    assert.match(svg, fallback);
  }
});

test("Mermaid honors authored styles, scoped themes, and palette overrides", async (t) => {
  const { render } = await renderFixture(t);
  const styled = await render([
    "flowchart TD", "A:::highlight --> B", "classDef highlight fill:#123456,stroke:#abcdef,color:#fff",
    "style B fill:#fefefe",
  ].join("\n"), "mermaid-diagram-1");
  assert.match(styled, /<svg data-mermaid-palette="site"/);
  assert.match(styled, /fill="#123456" stroke="#abcdef"/);
  assert.match(styled, /<text fill="#fff"/);
  assert.match(styled, /fill="#fefefe"/);

  const themed = await render([
    "---", "config:", "  flowchart:", "    theme: forest", "---", "flowchart TD", "A --> B",
  ].join("\n"), "mermaid-diagram-2");
  assert.match(themed, /var\(--mermaid-mainBkg,#cde498\)/);
  assert.doesNotMatch(themed, /data-mermaid-palette|prefers-color-scheme/);

  const auto = await render("---\nconfig:\n  theme: auto\n---\nsequenceDiagram\nA->>B: Hello", "mermaid-diagram-3");
  assert.match(auto, /<svg data-mermaid-palette="auto"/);
  assert.match(auto, /var\(--mermaid-signalColor,#ffffff\)/);
  assert.doesNotMatch(auto, /--mermaid-(?:fill|border)-0/);

  const custom = await render([
    '%%{init: {"themeVariables":{"mainBkg":"#123456","bkgColorArray":["#112233"],"borderColorArray":["#aabbcc"]}}}%%',
    "flowchart TD", "subgraph Group", "A --> B", "end",
  ].join("\n"), "mermaid-diagram-4");
  assert.match(custom, /<svg data-mermaid-palette="auto"/);
  assert.match(custom, /var\(--mermaid-mainBkg,#123456\)/);
  assert.match(custom, /fill="#112233" stroke="#aabbcc"/);
  assert.doesNotMatch(custom, /--mermaid-(?:fill|border)-0/);
});
