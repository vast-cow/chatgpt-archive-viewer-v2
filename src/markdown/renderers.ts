import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { init } from "mathjax";
import mermaid from "mermaid";
import { createHighlighter, bundledLanguages, bundledLanguagesAlias } from "shiki";
import type { BundledLanguage } from "shiki";
import { escapeHtml } from "../templates/html.ts";

const diagramId = "blog-rendered-diagram";
const diagramSettings = { securityLevel: "strict", fontFamily: "system-ui, sans-serif" } as const;
const mathSettings = {
  loader: { load: ["input/tex", "output/chtml", "ui/safe"] },
  chtml: { adaptiveCSS: true, fontURL: "./fonts" },
};

const aliases: Record<string, string> = { cmd: "bat", conf: "ini", "c++": "cpp", ssh: "ssh-config" };

export async function createRenderers(cache: string, mermaidVersion: string) {
  await mkdir(cache, { recursive: true });
  mermaid.initialize(diagramSettings);
  const themes = { light: "github-light", dark: "github-dark" } as const;
  const highlighter = await createHighlighter({ themes: Object.values(themes), langs: [] });
  let mathjax: ReturnType<typeof init> | undefined;
  const mathCache = new Map<string, Promise<string>>();
  const loaded = new Set<BundledLanguage>();

  async function renderMath(source: string, display: boolean) {
    const mj = await (mathjax ??= init(mathSettings).then((instance) => {
      // MathJax's Node entry point shares its output processor within the process.
      instance.startup.output.clearCache();
      return instance;
    }));
    const { adaptor } = mj.startup;
    const node = await mj.tex2chtmlPromise(source, { display });
    const [error] = adaptor.tags(node, "mjx-merror");
    if (error) {
      throw new Error(adaptor.getAttribute(error, "data-mjx-error") ?? "MathJax could not render this expression");
    }
    return `<span class="math ${display ? "math-display" : "math-inline"}">${adaptor.outerHTML(node)}</span>`;
  }

  async function cachedDiagram(source: string) {
    const hash = createHash("sha256").update(JSON.stringify({
      kind: "mermaid", source, settings: diagramSettings, version: mermaidVersion,
    })).digest("hex");
    const file = join(cache, hash + ".html");
    try {
      return await readFile(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const { svg } = await mermaid.render(diagramId, source);
    const temp = `${file}.${process.pid}.tmp`;
    await writeFile(temp, svg);
    await rename(temp, file);
    return svg;
  }

  return {
    math(source: string, display: boolean) {
      const key = JSON.stringify([source, display]);
      const cached = mathCache.get(key);
      if (cached) return cached;
      const result = renderMath(source, display);
      mathCache.set(key, result);
      if (mathCache.size > 2048) mathCache.delete(mathCache.keys().next().value!);
      return result;
    },
    async mathStylesheet() {
      const mj = await mathjax;
      if (!mj) throw new Error("MathJax was not initialized.");
      const css = mj.startup.adaptor.cssText(mj.chtmlStylesheet());
      if (!css.trim()) throw new Error("MathJax produced an empty stylesheet.");
      return css;
    },
    async diagram(source: string, id: string) {
      const svg = await cachedDiagram(source);
      const ids = new Set(Array.from(svg.matchAll(/\sid="([^"]+)"/g), (match) => match[1]));
      const namespace = (local: string) => local === diagramId ? id : `${id}-${encodeURIComponent(local)}`;
      return svg.replace(/(\sid=")([^"]+)"/g, (_, prefix: string, local: string) => `${prefix}${namespace(local)}"`)
        .replace(/(url\(#|\bhref="#)([^)"\s]+)/g, (match, prefix: string, local: string) =>
          ids.has(local) ? prefix + namespace(local) : match)
        .replace(/(aria-(?:labelledby|describedby)=")([^"]+)"/g, (_, prefix: string, refs: string) =>
          prefix + refs.split(" ").map((local) => ids.has(local) ? namespace(local) : local).join(" ") + '"');
    },
    async code(source: string, info: string) {
      const lang = aliases[info.toLowerCase()] ?? info.toLowerCase();
      if (!Object.hasOwn(bundledLanguages, lang) && !Object.hasOwn(bundledLanguagesAlias, lang)) {
        return `<pre><code>${escapeHtml(source)}</code></pre>`;
      }
      const language = lang as BundledLanguage;
      if (!loaded.has(language)) {
        await highlighter.loadLanguage(language);
        loaded.add(language);
      }
      return highlighter.codeToHtml(source, { lang: language, themes, defaultColor: false });
    },
    dispose() { highlighter.dispose(); },
  };
}

export type Renderers = Awaited<ReturnType<typeof createRenderers>>;
