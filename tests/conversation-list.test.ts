import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ListDocument } from "../src/archive/list.ts";
import { archiveUrl, parseArchiveRoute } from "../src/archive/route.ts";
import { createJsonWriter } from "../src/build/json.ts";
import { writeConversationLists } from "../src/build/list.ts";
import { readGzip } from "./build-fixture.ts";

test("shared list JSON contains ordered conversations at batch boundaries", async (t) => {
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
          url: `${base.pathname}#?c=${source}/${id}`, messageCount: 1, untitled: index === 0 || undefined,
        };
      });
      const { data, pages } = await writeConversationLists(output, ordered, { chatgpt, codex }, createJsonWriter().write);
      assert.match(data.hash, /^[a-f\d]{16}$/);
      assert.deepEqual(data.counts, { chatgpt, codex });
      const folder = join(output, "list", data.hash);
      const expectedFiles = new Set<string>();
      const sources = [
        { offset: 0, values: ordered },
        { offset: 0, values: ordered.slice(0, chatgpt) },
        { offset: chatgpt, values: ordered.slice(chatgpt) },
      ];

      for (const { offset, values } of sources) {
        const urls: string[] = [];
        const count = Math.ceil(values.length / 50);
        for (let page = 1; page <= count; page++) {
          const index = (page - 1) * 50;
          const expected = values.slice(index, index + 50);
          const file = `${offset + index + 1}-${offset + index + expected.length}.json.gz`;
          expectedFiles.add(file);
          const entries: ListDocument[] = JSON.parse(await readGzip(join(folder, file)));
          assert.deepEqual(entries, JSON.parse(JSON.stringify(expected)));
          assert.ok(entries.length <= 50);
          urls.push(...entries.map(({ url }) => url));
          for (const entry of entries) {
            assert.deepEqual(Object.keys(entry).sort(),
              ["description", "id", "messageCount", "published", "source", "title", "url",
                ...(entry.id === "1" ? ["untitled"] : [])].sort());
          }
        }
        assert.deepEqual(urls, values.map(({ url }) => url));
        assert.equal(new Set(urls).size, urls.length);
      }
      assert.equal(pages, expectedFiles.size);
      assert.deepEqual((await readdir(folder)).sort(), [...expectedFiles].sort());
      assert.deepEqual(await readdir(join(output, "list")), [data.hash]);
      assert.deepEqual(await readdir(output), ["list"]);
    });
  }
});

test("archive routes round-trip source, encoded anchors and duplicate IDs under a base path", () => {
  const route = { conversation: "chatgpt/~YWJj~2", source: "all", anchor: "message-脚注 & 100%" } as const;
  const href = archiveUrl("/private/archive/", route);
  assert.ok(href.startsWith("/private/archive/#?c=chatgpt/~YWJj~2&source=all&anchor="));
  assert.deepEqual(parseArchiveRoute(new URL(href, "http://localhost").hash), route);
  assert.equal(archiveUrl("/private/archive/"), "/private/archive/");
  assert.equal(parseArchiveRoute("#?source=unknown").source, undefined);
  assert.deepEqual(parseArchiveRoute("#old-anchor"), {});
});
