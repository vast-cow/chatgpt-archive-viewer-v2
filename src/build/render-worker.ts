import { readFile, rm } from "node:fs/promises";
import { parentPort, workerData } from "node:worker_threads";
import { createRenderers } from "../markdown/renderers.ts";
import { renderConversation } from "./conversation.ts";
import { spillResult } from "./render-work.ts";
import type { RenderInput, WorkerJob, WorkerOptions, WorkerResult } from "./render-work.ts";

const options = workerData as WorkerOptions;
const port = parentPort!;
const base = new URL(options.base);
const renderers = await createRenderers(options.cache, options.mermaidVersion, options.refresh, options.work);

async function render({ sequence, input, inputFile }: WorkerJob) {
  const { conversation, pageId, resolved } = JSON.parse(input ?? await readFile(inputFile!, "utf8")) as RenderInput;
  if (inputFile) await rm(inputFile);
  const start = performance.now();
  const result = await renderConversation(conversation, base, renderers, resolved, pageId);
  const elapsed = performance.now() - start;
  const file = await spillResult(options.work, sequence, result);
  const response: WorkerResult = { sequence, elapsed, ...(file ? { file } : { result }) };
  port.postMessage(response);
}

let active: Promise<void> | undefined;
port.on("message", async (job: WorkerJob | null) => {
  if (job) {
    active = render(job);
    await active;
  } else {
    await active;
    renderers.dispose();
    port.close();
  }
});
