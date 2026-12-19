import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fillMath } from "../markdown/math-fragments.ts";
import type { MathOutcome } from "../markdown/math-fragments.ts";
import { createMathRenderer, mathSettings } from "../markdown/math.ts";
import type { RenderedConversation } from "./conversation.ts";

type MathPage = Omit<RenderedConversation, "search">;
type WritePage = (page: MathPage, content: Awaited<ReturnType<typeof fillMath>>, sequence: number) => Promise<void>;

const format = 1;
const mathjaxEntry = import.meta.resolve("mathjax");
const requireFromMathJax = createRequire(mathjaxEntry);
export const mathFontPackage = requireFromMathJax.resolve("@mathjax/mathjax-newcm-font/package.json");

async function* lines(path: string) {
  const handle = await open(path);
  const stream = handle.createReadStream();
  const reader = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    yield* reader;
  } finally {
    reader.close();
    stream.destroy();
    await handle.close();
  }
}

// Validate the complete cache before replay so a corrupt tail cannot affect staged pages.
async function readStylesheet(path: string, key: string, count: number, signal: AbortSignal): Promise<string | null | undefined> {
  try {
    const hash = createHash("sha256");
    let index = -1;
    let css: string | null | undefined;
    for await (const line of lines(path)) {
      signal.throwIfAborted();
      if (index === -1) {
        if (line !== key) return;
      } else if (index < count) {
        if (!line.startsWith('{"html":"') && !line.startsWith('{"error":"')) return;
        hash.update(line).update("\n");
      } else if (index === count) {
        const trailer = JSON.parse(line) as { css?: string | null; hash?: string } | null;
        css = trailer?.css;
        if ((css !== null && (typeof css !== "string" || !css.trim())) ||
            trailer?.hash !== hash.update(JSON.stringify(css)).digest("hex")) return;
      } else {
        return;
      }
      index++;
    }
    if (index === count + 1) return css;
  } catch (error) {
    if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export function queueMath(root: string, work: string, cachePath: string | undefined, refresh: boolean, signal: AbortSignal) {
  const pending: number[] = [];
  const orderedMath = createHash("sha256");
  let count = 0;
  const pagePath = (sequence: number) => join(work, `math-page-${sequence}.json`);

  return {
    async add(page: MathPage, sequence: number) {
      signal.throwIfAborted();
      if (cachePath) {
        for (const { source, display } of page.requests) {
          orderedMath.update(JSON.stringify([source, display])).update("\n");
        }
        count += page.requests.length;
      }
      await writeFile(pagePath(sequence), JSON.stringify(page));
      pending.push(sequence);
    },
    async finish(writePage: WritePage) {
      signal.throwIfAborted();
      if (!pending.length) return { css: null, reused: false };
      let key = "";
      if (cachePath) {
        const [mathjax, fonts, implementation] = await Promise.all([
          readFile(join(root, "node_modules", "mathjax", "package.json"), "utf8"),
          readFile(mathFontPackage, "utf8"),
          readFile(new URL("../markdown/math.ts", import.meta.url), "utf8"),
        ]);
        key = orderedMath.update(JSON.stringify([
          format, mathSettings, JSON.parse(mathjax).version, JSON.parse(fonts).version, implementation, process.version,
        ])).digest("hex");
      }
      signal.throwIfAborted();
      const cachedCss = cachePath && !refresh ? await readStylesheet(cachePath, key, count, signal) : undefined;
      const cached = cachePath && cachedCss !== undefined ? lines(cachePath) : undefined;
      const temporary = cachePath && !cached ? join(work, `math-${randomUUID()}.tmp`) : undefined;
      const math = createMathRenderer();
      const hash = createHash("sha256");
      let hasMath = false;
      let converted = false;
      try {
        if (cached) await cached.next();
        if (temporary && cachePath) await mkdir(dirname(cachePath), { recursive: true });
        signal.throwIfAborted();
        const output = temporary ? await open(temporary, "wx", 0o600) : undefined;
        let css: string | null;
        try {
          await output?.writeFile(key + "\n");
          for (const sequence of pending) {
            signal.throwIfAborted();
            const path = pagePath(sequence);
            const page = JSON.parse(await readFile(path, "utf8")) as MathPage;
            const outcomes: string[] = [];
            const content = await fillMath(page.html, page.requests, page.insertions, page.warnings, async (request) => {
              signal.throwIfAborted();
              if (cached) {
                const entry = await cached.next();
                if (entry.done) throw new Error("Unexpected end of MathJax cache.");
                return JSON.parse(entry.value) as MathOutcome;
              }
              const result = await math.convert(request);
              converted ||= "html" in result;
              if (output) outcomes.push(JSON.stringify(result) + "\n");
              return result;
            });
            if (output) {
              const data = outcomes.join("");
              hash.update(data);
              await output.writeFile(data);
            }
            hasMath ||= content.hasMath;
            await writePage(page, content, sequence);
            await rm(path);
          }
          css = cachedCss !== undefined ? cachedCss : (converted && (hasMath || output) ? await math.mathStylesheet() : null);
          if (output) {
            await output.writeFile(JSON.stringify({ css, hash: hash.update(JSON.stringify(css)).digest("hex") }) + "\n");
          }
        } finally {
          await output?.close();
        }
        signal.throwIfAborted();
        if (temporary && cachePath) await rename(temporary, cachePath);
        return { css: hasMath ? css : null, reused: Boolean(cached) };
      } finally {
        await cached?.return(undefined);
        if (temporary) await rm(temporary, { force: true });
      }
    },
    async clean() {
      if (cachePath && !pending.length) await rm(cachePath, { force: true });
    },
  };
}
