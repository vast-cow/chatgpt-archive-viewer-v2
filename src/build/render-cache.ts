import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RenderedConversation } from "./conversation.ts";

const format = 1;
const implementation = [
  "src/archive/types.ts", "src/archive/route.ts", "src/build/conversation.ts", "src/markdown/markdown.ts",
  "src/markdown/math-fragments.ts", "src/markdown/renderers.ts", "src/markdown/syntax.ts",
  "src/client/labels.ts", "src/templates/html.ts", "src/templates/shared.ts",
  "package-lock.json",
];
const libraries = ["mdast-util-from-markdown", "mermaid", "micromark", "rehype-stringify", "remark-gfm", "remark-parse", "remark-rehype", "shiki", "unified"];
const filenamePattern = /^[a-f0-9]{64}\.json$/;

function digest(value: string | Buffer) {
  return createHash("sha256").update(value).digest("hex");
}

async function readOptional(path: string) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

async function atomicWrite(path: string, contents: string, work: string) {
  const temporary = join(work, `conversation-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, contents, { mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function openRenderCache(root: string, directory: string, base: URL, refresh: boolean, work: string) {
  // Include the assistant syntax extension and the modules it uses to resolve and render nodes.
  const rich = (await readdir(join(root, "src/rich"))).filter((name) => name.endsWith(".ts")).sort();
  const sources = await Promise.all([...implementation, ...rich.map((name) => `src/rich/${name}`)].map(async (file) => digest(await readFile(join(root, file)))));
  const versions = await Promise.all(libraries.map(async (name) =>
    JSON.parse(await readFile(join(root, "node_modules", name, "package.json"), "utf8")).version));
  const signature = digest(JSON.stringify([format, base.pathname, sources, versions, process.version]));
  await mkdir(directory, { recursive: true });
  const active = new Set<string>();

  return {
    entry(id: string, input: string) {
      const name = digest(id) + ".json";
      active.add(name);
      const path = join(directory, name);
      const key = createHash("sha256").update(signature).update("\n").update(input).digest("hex");
      return {
        async read(): Promise<RenderedConversation | undefined> {
          if (refresh) return;
          const contents = await readOptional(path);
          // The header also rejects truncated files and edits to otherwise valid JSON.
          const prefix = `{"key":"${key}","hash":"`;
          if (!contents?.startsWith(prefix) || !contents.endsWith("}")) return;
          const suffix = '","result":';
          const hashEnd = prefix.length + 64;
          if (!contents.startsWith(suffix, hashEnd)) return;
          const data = contents.slice(hashEnd + suffix.length, -1);
          if (digest(data) !== contents.slice(prefix.length, hashEnd)) return;
          try {
            const result = JSON.parse(data) as Partial<RenderedConversation> | null;
            if (typeof result?.html === "string" && result.meta?.id === id && result.search?.id === id &&
                Array.isArray(result.requests) && Array.isArray(result.insertions) && Array.isArray(result.warnings)) {
              return result as RenderedConversation;
            }
          } catch (error) {
            if (!(error instanceof SyntaxError)) throw error;
          }
        },
        async write(result: RenderedConversation) {
          const data = JSON.stringify(result);
          await atomicWrite(path, `{"key":"${key}","hash":"${digest(data)}","result":${data}}`, work);
        },
      };
    },
    async clean(signal: AbortSignal) {
      for (const name of await readdir(directory)) {
        signal.throwIfAborted();
        if (filenamePattern.test(name) && !active.has(name)) await rm(join(directory, name), { force: true });
      }
    },
  };
}
