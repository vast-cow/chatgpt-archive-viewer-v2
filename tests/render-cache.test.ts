import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFile, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { search } from "../site.config.ts";
import { chatRecord, createBuildFixture } from "./build-fixture.ts";

test("render cache tracks conversation and attachment changes independently of layout and search", { timeout: 90_000 }, async (t) => {
  const fixture = await createBuildFixture(t);
  const { archive, cache, chatgpt, directory, output } = fixture;
  await fixture.configure({ ...search, browsers: { chrome: true, chromium: false, firefox: false, webkitgtk: false } });
  const attached = chatRecord("attached", "Attached", "[Download](sandbox:/file-example.dat)");
  const message = attached.mapping.user.message;
  Object.assign(message, { metadata: { attachments: [{ id: "file-example", name: "file-example.dat" }] } });
  await writeFile(join(chatgpt, "attached.json"), JSON.stringify([attached]));
  await fixture.attachment("file-example.dat", "first contents");
  await fixture.writeChat("plain", "Unchanged text", "Plain");

  const renderCache = join(cache, "render", "conversations");
  const name = (id: string) => createHash("sha256").update("chatgpt/" + id).digest("hex") + ".json";
  const attachedPage = () => readFile(join(output, "chatgpt", "attached.html"), "utf8");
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
  assert.ok(firstFile);
  assert.ok((await attachedPage()).includes("/attachments/" + firstFile));
  await appendFile(join(directory, "src/templates/pages.ts"), "\n// Layout cache test\n");
  await appendFile(join(directory, "site.config.ts"), '\nsite.title = "New Site Name";\n');
  build(2, 0, ["--refresh-search-cache"]);
  assert.match(await attachedPage(), /Attached · New Site Name/);
  assert.deepEqual(await assets(), [firstFile]);

  await fixture.attachment("file-example.dat", Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  build(1, 1);
  const [image] = await assets();
  assert.match(image, /\.png$/);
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
});
