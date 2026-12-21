import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { search } from "../site.config.ts";
import { chatRecord, createBuildFixture, bodyHash, readBody } from "./build-fixture.ts";

const oneBrowser = { ...search, browsers: { chrome: true, chromium: false, firefox: false, webkitgtk: false } };

test("render cache tracks conversation and attachment changes independently of layout and search", { timeout: 90_000 }, async (t) => {
  const fixture = await createBuildFixture(t);
  const { archive, cache, chatgpt, directory, output } = fixture;
  await fixture.configure(oneBrowser);
  const attached = chatRecord("attached", "Attached", "[Download](sandbox:/file-example.dat)");
  const message = attached.mapping.user.message;
  Object.assign(message, { metadata: { attachments: [{ id: "file-example", name: "file-example.dat" }] } });
  await writeFile(join(chatgpt, "attached.json"), JSON.stringify([attached]));
  await fixture.attachment("file-example.dat", "first contents");
  await fixture.writeChat("plain", "Unchanged text", "Plain");

  const renderCache = join(cache, "render", "conversations");
  const name = (id: string) => createHash("sha256").update("chatgpt/" + id).digest("hex") + ".json";
  const attachedPage = async () => (await readBody(output, "chatgpt/attached")).html;
  const assets = () => readdir(join(output, "attachments"));
  function build(hits: number, regenerated: number, args: string[] = []) {
    const result = fixture.build(args);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.ok(result.stdout.includes(`${hits} hits, ${regenerated} regenerated`), result.stdout);
    return result.stdout;
  }

  build(0, 2);
  assert.deepEqual((await readdir(renderCache)).sort(), [name("attached"), name("plain")].sort());
  const [firstFile] = await assets();
  const initialBodyHash = await bodyHash(output, "chatgpt/attached");
  const plainHash = await bodyHash(output, "chatgpt/plain");
  const initialMaps = await readdir(join(output, "body-map"));
  assert.ok(firstFile);
  assert.ok((await attachedPage()).includes("/attachments/" + firstFile));
  await appendFile(join(directory, "src/templates/pages.ts"), "\n// Layout cache test\n");
  await appendFile(join(directory, "site.config.ts"), '\nsite.title = "New Site Name";\n');
  build(2, 0, ["--refresh-search-cache"]);
  assert.match(await readFile(join(output, "index.html"), "utf8"), /New Site Name/);
  assert.equal(await bodyHash(output, "chatgpt/attached"), initialBodyHash);
  assert.deepEqual(await readdir(join(output, "body-map")), initialMaps);
  assert.deepEqual(await assets(), [firstFile]);

  await fixture.attachment("file-example.dat", Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  build(1, 1);
  const [image] = await assets();
  assert.match(image, /\.png$/);
  assert.notEqual(await bodyHash(output, "chatgpt/attached"), initialBodyHash);
  assert.equal(await bodyHash(output, "chatgpt/plain"), plainHash);
  assert.equal((await readdir(join(output, "body-map"))).filter((name) => !initialMaps.includes(name)).length, 1);
  assert.ok((await attachedPage()).includes(`<img src="/attachments/${image}"`));
  await rm(join(archive, "file-example.dat"));
  build(1, 1);
  assert.deepEqual(await assets(), []);
  assert.match(await attachedPage(), /File unavailable/);
  await fixture.attachment("file-example.dat", "first contents");
  build(1, 1);
  assert.deepEqual(await assets(), [firstFile]);

  await fixture.writeChat("plain", "Changed text", "Plain");
  await fixture.writeChat("new", "New text", "New");
  await rm(join(chatgpt, "attached.json"));
  build(0, 2);
  assert.deepEqual((await readdir(renderCache)).sort(), [name("new"), name("plain")].sort());
  assert.deepEqual(await assets(), []);
  const manifest = JSON.parse(await readFile(join(output, "search/manifest.json"), "utf8"));
  const recent = await readFile(join(output, "search", manifest.recent), "utf8");
  assert.match(recent, /Changed text/);
  assert.match(recent, /New text/);
  assert.doesNotMatch(recent, /attached/);

  const entry = join(renderCache, name("plain"));
  const good = await readFile(entry, "utf8");
  await writeFile(entry, good.replace("Changed text", "Corrupt text"));
  build(1, 1);
  assert.equal(await readFile(entry, "utf8"), good);
  const refreshed = build(0, 2, ["--refresh-render-cache"]);
  assert.match(refreshed, /2 cached, 0 to segment/);

  await appendFile(join(directory, "site.config.ts"), "\nrender.cache = false;\n");
  await writeFile(entry, "invalid");
  await rm(join(chatgpt, "plain.json"));
  build(0, 1, ["--refresh-render-cache"]);
  assert.equal(await readFile(entry, "utf8"), "invalid");
  const cleaned = spawnSync(process.execPath, ["src/build/clean.ts"], { cwd: directory, encoding: "utf8" });
  assert.equal(cleaned.status, 0, cleaned.stderr);
  await assert.rejects(readdir(renderCache), { code: "ENOENT" });
  await assert.rejects(readdir(output), { code: "ENOENT" });
});

async function outputHashes(directory: string) {
  const files = (await readdir(directory, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
  const hashes = new Map<string, string>();
  for (const file of files) {
    const path = join(file.parentPath, file.name);
    hashes.set(path.slice(directory.length), createHash("sha256").update(await readFile(path)).digest("hex"));
  }
  return hashes;
}

test("worker limits preserve output and warning order, and an unexpected exit preserves dist", { timeout: 90_000 }, async (t) => {
  const fixture = await createBuildFixture(t);
  const { cache, chatgpt, codex, directory, output } = fixture;
  const diagram = "\n\n```mermaid\nflowchart TD\nA --> B\n```";
  const fenced = "\n\n```typescript\nexport const value = 3;\n```";
  await writeFile(join(chatgpt, "mixed.json"), JSON.stringify([
    chatRecord("first", "First", "First question" + diagram + "\n\n```"),
    chatRecord("large", "Large", "Words in a synthetic paragraph.\n\n".repeat(1800) + diagram + fenced),
    chatRecord("math", "Math", String.raw`Math: \(\frac{a}{b}\) and \(\frac{<&\)` + diagram),
    chatRecord("last", "Last", "Last question\n\n~~~\nUnclosed fence"),
    chatRecord("other", "Other", "Repeating diagram" + diagram + fenced),
  ]));
  await writeFile(join(codex, "session.json"), JSON.stringify([{
    id: "session", title: "Codex session", turns: [{ id: "turn", role: "assistant", output_items: [
      { type: "partial_repo_snapshot", files: [{ path: "file.ts", contents: "const alpha = 1;" }] },
      { type: "message", content: [{ content_type: "repo_file_citation", path: "file.ts", line_range_start: 1 }] },
      { type: "pr", pr_title: "A change", pr_message: String.raw`Notes: \(\sqrt{x}\)`, output_diff: { diff: "+const beta = 2;" } },
    ] }],
  }]));
  let sequential: Map<string, string> | undefined;
  let warnings: string | undefined;
  for (const concurrency of [1, 2, 4]) {
    await fixture.configure(oneBrowser);
    await appendFile(join(directory, "site.config.ts"), `\nObject.assign(render, { cache: false, concurrency: ${concurrency} });\n`);
    const result = fixture.build(["--refresh-render-cache"]);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const limit = Math.min(concurrency, availableParallelism());
    assert.ok(result.stdout.includes(`actual parallelism ${limit} (${limit === 1 ? 0 : limit} workers)`), result.stdout);
    assert.match(result.stdout, /0 hits, 6 regenerated/);
    const hashes = await outputHashes(output);
    if (sequential) {
      assert.deepEqual(hashes, sequential);
      assert.equal(result.stderr, warnings);
    } else {
      sequential = hashes;
      warnings = result.stderr;
      assert.match(warnings, /first&anchor=[^\n]+unclosed code fence\n.*math&anchor=[^\n]+Missing close brace\n.*last&anchor=[^\n]+unclosed code fence/);
      const { html: session } = await readBody(output, "codex/session");
      assert.match(session, /file\.ts:L1/);
      assert.match(session, /class="shiki/);
      assert.match(session, /jax="CHTML"/);
    }
    await assert.rejects(readdir(join(cache, "render")), { code: "ENOENT" });
  }

  if (availableParallelism() > 1) {
    await writeFile(join(directory, "src/build/render-worker.ts"), `
      import { writeFile } from "node:fs/promises";
      import { join } from "node:path";
      import { workerData } from "node:worker_threads";
      await writeFile(join(workerData.work, "abandoned-worker-output"), "partial");
      process.exit(17);
    `);
    const failed = fixture.build();
    assert.equal(failed.status, 1, failed.stdout + failed.stderr);
    assert.match(failed.stderr, /Conversation render worker exited unexpectedly \(code 17\)/);
    assert.deepEqual(await outputHashes(output), sequential);
    assert.ok((await readdir(cache)).every((name) => !name.startsWith("build-") && name !== "build.lock"));
  }
  await appendFile(join(directory, "site.config.ts"), "\nrender.concurrency = 1.5;\n");
  const invalid = fixture.build();
  assert.equal(invalid.status, 1, invalid.stdout + invalid.stderr);
  assert.match(invalid.stderr, /render\.concurrency.*positive integer/);
});

test("oversized Markdown survives worker input and output spilling", { timeout: 90_000 }, async (t) => {
  const fixture = await createBuildFixture(t);
  const { cache, chatgpt, directory, output } = fixture;
  await fixture.configure(oneBrowser);
  await appendFile(join(directory, "site.config.ts"), "\nObject.assign(render, { cache: false, concurrency: 4 });\n");
  const payload = "x".repeat(32 * 1024 * 1024) + "EOF";
  const record = chatRecord("oversized", "Oversized", "Saved path text");
  // Keep the large alternate path in HTML while search continues to index only the saved path.
  Object.assign(record.mapping, { alternate: chatRecord("other", "Other", `~~~unrecognized-language\n${payload}\n~~~`).mapping.user });
  await writeFile(join(chatgpt, "mixed.json"), JSON.stringify([
    chatRecord("before", "Before", "First"), record, chatRecord("after", "After", "Last"),
  ]));
  const result = fixture.build();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const { html } = await readBody(output, "chatgpt/oversized");
  assert.ok(html.includes(`<pre><code>${payload}</code></pre>`));
  assert.ok(html.includes(`~~~unrecognized-language\n${payload}\n~~~</template>`));
  assert.match(html, /id="message-alternate"[\s\S]*?data-parent="" hidden>/);
  assert.ok((await readdir(cache)).every((name) => !name.startsWith("build-") && name !== "build.lock"));
});
