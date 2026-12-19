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

port.on("message", async ({ sequence, input, inputFile }: WorkerJob) => {
  const { conversation, resolved } = JSON.parse(input ?? await readFile(inputFile!, "utf8")) as RenderInput;
  if (inputFile) await rm(inputFile);
  const start = performance.now();
  const result = await renderConversation(conversation, base, renderers, resolved);
  const elapsed = performance.now() - start;
  const file = await spillResult(options.work, sequence, result);
  const response: WorkerResult = { sequence, elapsed, ...(file ? { file } : { result }) };
  port.postMessage(response);
});
