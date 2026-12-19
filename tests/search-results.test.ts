import assert from "node:assert/strict";
import { test } from "node:test";
import { rankSearchResults, searchPage } from "../src/client/search-results.ts";
import { createUnsplitIndex } from "../src/search/build.ts";
import { collectPostings, intersectPostings } from "../src/search/engine.ts";
import { createIntlTokenizer } from "../src/search/tokenize.ts";
import type { SegmentedDocument } from "../src/search/types.ts";

test("title search uses normalized words and only the last word can match a prefix", async () => {
  const tokenize = createIntlTokenizer();
  const titles = ["FFmpeg and ＧＰＴ", "C++", "mDNS", "ＧＰＴ with FFMPEG"];
  const documents = titles.map((title, id): SegmentedDocument<number> => ({
    id, title: tokenize(title).map((term) => [term, 1]), description: [], headings: [], body: [], code: [],
  }));
  const index = createUnsplitIndex(documents, "title");
  const ids = async (query: string) =>
    intersectPostings(await collectPostings(tokenize(query), async () => [index])).map(({ id }) => id).sort();
  for (const [query, expected] of [
    ["ffm", [0, 3]], ["mpeg", []], ["Ｃ++", [1]], ["++", []], ["DNS", []],
    ["ＦＦＭＰＥＧ　gp", [0, 3]], ["ffm gpt", []],
  ] as const) {
    assert.deepEqual(await ids(query), expected, query);
  }
});

test("the three search orders use search scores, title matches and conversation order", () => {
  const hits = [
    { id: 3, score: 21 }, { id: 4, score: 21 }, { id: 5, score: 20 },
    { id: 2, score: 24 }, { id: 1, score: 40 }, { id: 0, score: 30 },
  ];
  const titles = [1, 3, 5];
  assert.deepEqual(rankSearchResults([...hits], titles, "full-text-first"), [1, 0, 2, 4, 3, 5]);
  assert.deepEqual(rankSearchResults([...hits], titles, "title-first"), [5, 3, 1, 0, 2, 4]);
  assert.deepEqual(rankSearchResults([...hits], titles, "relevance"), [1, 3, 5, 0, 2, 4]);
});

test("pagination reports the total and emits each result exactly once at page boundaries", () => {
  for (const count of [0, 1, 20, 21, 40, 41]) {
    const ids = Array.from({ length: count }, (_, i) => count - 1 - i);
    const pages = Array.from({ length: Math.max(1, Math.ceil(count / 20)) }, (_, i) => searchPage(ids, i + 1));
    assert.ok(pages.every((page) => page.count === count && page.ids.length <= 20));
    assert.deepEqual(pages.flatMap((page) => page.ids), ids);
  }
});
