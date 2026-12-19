import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ListDocument } from "../src/archive/list.ts";
import { writeConversationLists } from "../src/build/list.ts";

test("list HTML and shared JSON contain the same ordered conversations at page boundaries", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "conversation-list-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const base = new URL("http://localhost/private/archive/");
  const cases = [
    ...[0, 1, 49, 50, 51, 100].map((count) => [count, 0]),
    ...[1, 49, 50, 51, 100].map((count) => [0, count]),
    [1, 49], [49, 51], [50, 51], [51, 49], [100, 100],
  ];
  for (const [chatgpt, codex] of cases) {
    await t.test(`${chatgpt} ChatGPT and ${codex} Codex conversations`, async () => {
      const output = join(directory, `${chatgpt}-${codex}`);
      const ordered = Array.from({ length: chatgpt + codex }, (_, index): ListDocument => {
        const id = String(index + 1);
        const source = index < chatgpt ? "chatgpt" : "codex";
        return {
          id, source, title: `Title ${id}`, description: "", published: "",
          url: `${base.pathname}${source}/${id}.html`, messageCount: 1, untitled: index === 0 || undefined,
        };
      });
      const { data, pages } = await writeConversationLists(output, base, ordered, { chatgpt, codex });
      assert.match(data.hash, /^[a-f\d]{16}$/);
      assert.deepEqual(data.counts, { chatgpt, codex });
      const folder = join(output, "list", data.hash);
      const expectedFiles = new Set<string>();
      const expectedHtml = new Set<string>();
      const sources = [
        { name: "all", offset: 0, values: ordered },
        { name: "chatgpt", offset: 0, values: ordered.slice(0, chatgpt) },
        { name: "codex", offset: chatgpt, values: ordered.slice(chatgpt) },
      ];

      for (const { name, offset, values } of sources) {
        const urls: string[] = [];
        const count = Math.max(1, Math.ceil(values.length / 50));
        for (let page = 1; page <= count; page++) {
          const index = (page - 1) * 50;
          const expected = values.slice(index, index + 50);
          const filename = name === "all" && page === 1 ? "index.html" : `list/${name}-${page}.html`;
          expectedHtml.add(filename);
          const html = await readFile(join(output, filename), "utf8");
          const links = [...html.matchAll(/class="conversation-entry"><a href="([^"]+)"/g)].map((match) => match[1]);
          assert.deepEqual(links, expected.map(({ url }) => url));
          urls.push(...links);
          if (!expected.length) continue;

          const file = `${offset + index + 1}-${offset + index + expected.length}.json`;
          expectedFiles.add(file);
          const entries: ListDocument[] = JSON.parse(await readFile(join(folder, file), "utf8"));
          assert.deepEqual(entries, JSON.parse(JSON.stringify(expected)));
          assert.ok(entries.length <= 50);
          for (const entry of entries) {
            assert.deepEqual(Object.keys(entry).sort(),
              ["description", "id", "messageCount", "published", "source", "title", "url",
                ...(entry.id === "1" ? ["untitled"] : [])].sort());
          }
        }
        assert.deepEqual(urls, values.map(({ url }) => url));
        assert.equal(new Set(urls).size, urls.length);
      }
      assert.equal(pages, expectedHtml.size);
      assert.deepEqual((await readdir(folder)).sort(), [...expectedFiles].sort());
      assert.deepEqual((await readdir(join(output, "list"))).sort(),
        [data.hash, ...[...expectedHtml].filter((file) => file.startsWith("list/")).map((file) => file.slice(5))].sort());
    });
  }
});
