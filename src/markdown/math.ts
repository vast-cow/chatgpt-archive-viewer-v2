import { init } from "mathjax";
import type { MathOutcome, MathRequest } from "./math-fragments.ts";

export const mathSettings = {
  loader: { load: ["input/tex", "output/chtml", "ui/safe"] },
  chtml: { adaptiveCSS: true, fontURL: "./fonts" },
};

export function createMathRenderer() {
  let mathjax: ReturnType<typeof init> | undefined;
  const mathCache = new Map<string, Promise<string>>();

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

  return {
    async convert({ source, display }: MathRequest): Promise<MathOutcome> {
      const key = JSON.stringify([source, display]);
      let result = mathCache.get(key);
      if (!result) {
        result = renderMath(source, display);
        mathCache.set(key, result);
        if (mathCache.size > 2048) mathCache.delete(mathCache.keys().next().value!);
      }
      try {
        return { html: await result };
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
      }
    },
    async mathStylesheet() {
      const mj = await mathjax;
      if (!mj) throw new Error("MathJax was not initialized.");
      const css = mj.startup.adaptor.cssText(mj.chtmlStylesheet());
      if (!css.trim()) throw new Error("MathJax produced an empty stylesheet.");
      return css;
    },
  };
}
