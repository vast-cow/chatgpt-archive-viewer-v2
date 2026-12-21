import assert from "node:assert/strict";
import { test } from "node:test";
import { restoreChatGPT } from "../src/archive/chatgpt.ts";
import type { Attachments } from "../src/archive/attachments.ts";
import { renderConversation } from "../src/build/conversation.ts";
import { createRenderers } from "../src/markdown/renderers.ts";

const files = { resolve: (_id: string, name: string) => ({ name }), forMessage: () => [] } as unknown as Attachments;

export async function renderRichFixture(assistant: string, metadata: object = {}, user = "<Cite ref='user-example'/>") {
  const conversation = restoreChatGPT({
    id: "synthetic", current_node: "assistant",
    mapping: {
      user: { message: { author: { role: "user" }, content: { content_type: "text", parts: [user] } } },
      assistant: { parent: "user", message: { author: { role: "assistant" },
        content: { content_type: "text", parts: [assistant] }, metadata } },
    },
  }, files);
  const renderers = await createRenderers(undefined, "test");
  try {
    return await renderConversation(conversation, new URL("https://example.test/archive/"), renderers,
      conversation.messages.map(() => []));
  } finally { renderers.dispose(); }
}

test("renders assistant citations, links and writing while preserving code and the original text", async () => {
  const source = [
    'Read <Cite refs={["turn1search2", "turn1search9"]}/> and citeturn1search2.',
    '<FileCite ref_id="turn2file1" line_range_start={3} line_range_end={7}/>',
    '<Link url="https://example.test/path?q=1&amp;b=2" title="Example link"/>',
    '<Entity value="Example entity" category="concept"/> <FollowUp query="Next question" value="Next step"/>',
    '<WritingBlock id="private-id" subject="Example draft">\n**Bold draft** with <Link url="https://example.test">nested link</Link>.\n</WritingBlock>',
    '<CodeBlock language="js">\nconst sample = "<Cite ref=\'example\'/>";\n</CodeBlock>',
    ' `<Link title="inline example"/>`',
    '~~~html\n<Cite ref="fenced-example"/>\ncitefenced\n~~~',
    '> A quote with <Link title="quoted label"/>',
  ].join("\n\n");
  const result = await renderRichFixture(source, {
    content_references: [{ type: "grouped_webpages", items: [{ refs: [{ turn_index: 1, ref_type: "search", ref_index: 2 }],
      url: "https://example.test/resolved" }] }],
    search_result_groups: [{ entries: [{ url: "https://example.test/resolved", title: "Resolved source" }] }],
  });
  assert.match(result.html, /anchor=message-assistant-reference-1[^>]*title="turn1search2"|title="turn1search2"[^>]*anchor=message-assistant-reference-1/);
  assert.match(result.html, /class="rich-citation" title="turn1search9">/);
  assert.match(result.html, /title="turn2file1 · L3–7"/);
  assert.match(result.html, /Example link<\/a>/);
  assert.match(result.html, /<strong>Bold draft<\/strong> with <a[^>]*>nested link<\/a>/);
  assert.match(result.html, /class="js-only copy-code"/);
  assert.match(result.html, /<code>(?:&lt;|&#x3C;)Link title="inline example"\/?(?:&gt;|>)<\/code>/);
  assert.match(result.html, /&lt;Cite ref='user-example'\/?&gt;|&#x3C;Cite ref='user-example'\/?\s*>/);
  assert.match(result.html, /class="rich-source"/);
  assert.match(result.html, /<blockquote>\s*<p>A quote with <span[^>]*>quoted label/);
  assert.match(result.search.headings, /Example draft/);
  assert.match(result.search.body, /Bold draft with nested link/);
  assert.doesNotMatch(result.search.body, /private-id|turn1search2|archiverichplaceholder/);
  assert.match(result.search.code, /fenced-example/);
  assert.match(result.search.code, /const sample/);
});

test("keeps visible text when a block is incomplete and rejects unsafe link destinations", async () => {
  const result = await renderRichFixture([
    '<WritingBlock id="test">', "Still readable.",
    '<Link url="javascript:alert(1)" title="Unsafe example"/>',
    '<Cite ref="unkeyed"/> unknown{"internal":"payload"}',
  ].join("\n\n"));
  assert.match(result.html, /Still readable/);
  assert.match(result.html, /class="rich-source"/);
  assert.doesNotMatch(result.html, /href="javascript:/);
  assert.match(result.html, /title="unkeyed"/);
  assert.doesNotMatch(result.search.body, /internal|unkeyed/);
});
