import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { renderConversation } from "./conversation.ts";
import type { RenderedConversation } from "./conversation.ts";
import { spillResult } from "./render-work.ts";
import type { RenderInput, StoredResult, WorkerJob, WorkerOptions, WorkerResult } from "./render-work.ts";

export type RenderJob<Context> = { context: Context } & (
  { hit: RenderedConversation; input?: never } | { input: RenderInput; json?: string; hit?: never }
);

type Collect<Context> = (context: Context, result: RenderedConversation, hit: boolean, sequence: number) => Promise<void>;
type Waiting = { job: WorkerJob; bytes: number };

const inputLimit = 32 * 1024 * 1024;

function signalChange() {
  let notify!: () => void;
  const promise = new Promise<void>((resolve) => { notify = resolve; });
  return { promise, notify };
}

export async function renderInOrder<Context>(
  input: AsyncGenerator<RenderJob<Context>>, options: WorkerOptions, limit: number, signal: AbortSignal,
  collect: Collect<Context>,
) {
  signal.throwIfAborted();
  let elapsed = 0;
  if (limit === 1) {
    let renderers: Awaited<ReturnType<typeof import("../markdown/renderers.ts").createRenderers>> | undefined;
    let sequence = 0;
    const base = new URL(options.base);
    try {
      for await (const job of input) {
        signal.throwIfAborted();
        if (job.hit) {
          await collect(job.context, job.hit, true, sequence++);
          continue;
        }
        if (!renderers) {
          const { createRenderers } = await import("../markdown/renderers.ts");
          renderers = await createRenderers(options.cache, options.mermaidVersion, options.refresh, options.work);
        }
        signal.throwIfAborted();
        const start = performance.now();
        const { conversation, pageId, resolved } = job.input;
        const result = await renderConversation(conversation, base, renderers, resolved, pageId);
        elapsed += performance.now() - start;
        signal.throwIfAborted();
        await collect(job.context, result, false, sequence++);
      }
    } finally {
      renderers?.dispose();
    }
    return { parallelism: renderers ? 1 : 0, workers: 0, elapsed };
  }

  const entries = new Map<number, { context: Context; hit: boolean; output?: StoredResult }>();
  const waiting: Waiting[] = [];
  const workers = new Map<Worker, Promise<void>>();
  const idle: Worker[] = [];
  const running = new Map<Worker, { sequence: number; bytes: number }>();
  let next = 0;
  let sequence = 0;
  let inputBytes = 0;
  let blocked: Waiting | undefined;
  let done = false;
  let closing = false;
  let failure: unknown;
  let changed = signalChange();

  function fail(error: unknown) {
    failure ??= error;
    changed.notify();
  }

  function startWorker() {
    const worker = new Worker(new URL("./render-worker.ts", import.meta.url), { workerData: options });
    workers.set(worker, new Promise<void>((resolve) => worker.once("exit", () => resolve())));
    worker.on("error", (error) => fail(new Error("Conversation render worker failed.", { cause: error })));
    worker.on("exit", (code) => {
      if (!closing) fail(new Error(`Conversation render worker exited unexpectedly (code ${code}).`));
    });
    worker.on("messageerror", (error) => fail(new Error("Could not read a conversation worker response.", { cause: error })));
    worker.on("message", (response: WorkerResult) => {
      if (closing || failure) return;
      const current = running.get(worker);
      const entry = entries.get(response.sequence);
      if (!current || current.sequence !== response.sequence || !entry) {
        fail(new Error("Unexpected conversation worker response."));
        return;
      }
      running.delete(worker);
      idle.push(worker);
      inputBytes -= current.bytes;
      entry.output = response;
      elapsed += response.elapsed;
      dispatch();
      changed.notify();
    });
    return worker;
  }

  function dispatch() {
    if (failure || closing) return;
    if (blocked && inputBytes === 0) {
      waiting.push(blocked);
      inputBytes = blocked.bytes;
      blocked = undefined;
    }
    waiting.sort((a, b) => b.bytes - a.bytes || a.job.sequence - b.job.sequence);
    try {
      while (waiting.length && running.size < limit) {
        const current = waiting.shift()!;
        const worker = idle.pop() ?? startWorker();
        running.set(worker, { sequence: current.job.sequence, bytes: current.bytes });
        worker.postMessage(current.job);
      }
    } catch (error) {
      fail(new Error("Could not dispatch a conversation render job.", { cause: error }));
    }
  }

  async function drain() {
    let entry = entries.get(next);
    while (entry?.output) {
      if (failure) throw failure;
      const { output } = entry;
      const result = output.result ?? JSON.parse(await readFile(output.file!, "utf8")) as RenderedConversation;
      if (output.file) await rm(output.file);
      if (failure) throw failure;
      await collect(entry.context, result, entry.hit, next);
      entries.delete(next++);
      if (failure) throw failure;
      entry = entries.get(next);
    }
  }

  const interrupt = () => fail(signal.reason);
  signal.addEventListener("abort", interrupt, { once: true });
  try {
    for (;;) {
      if (failure) throw failure;
      await drain();
      // This window includes jobs being prepared or rendered and completed results waiting for earlier input.
      while (!done && !blocked && inputBytes < inputLimit && entries.size < 4 * limit) {
        if (failure) throw failure;
        const step = await input.next();
        if (failure) throw failure;
        if (step.done) {
          done = true;
          break;
        }
        const job = step.value;
        const index = sequence++;
        if (job.hit) {
          const file = index === next ? undefined : await spillResult(options.work, index, job.hit);
          entries.set(index, { context: job.context, hit: true, output: file ? { file } : { result: job.hit } });
          await drain();
        } else {
          entries.set(index, { context: job.context, hit: false });
          const payload = job.json ?? JSON.stringify(job.input);
          const bytes = Buffer.byteLength(payload);
          if (inputBytes + bytes > inputLimit) {
            // Keep this input on disk until the other admitted inputs finish. An oversized job runs alone.
            const inputFile = join(options.work, `render-input-${index}.json`);
            await writeFile(inputFile, payload);
            blocked = { job: { sequence: index, inputFile }, bytes };
          } else {
            inputBytes += bytes;
            waiting.push({ job: { sequence: index, input: payload }, bytes });
          }
        }
      }
      dispatch();
      if (failure) throw failure;
      if (done && !entries.size) break;
      await changed.promise;
      changed = signalChange();
    }
  } finally {
    closing = true;
    signal.removeEventListener("abort", interrupt);
    // Each worker finishes its admitted render and any writes before closing its port.
    for (const worker of workers.keys()) worker.postMessage(null);
    await Promise.all(workers.values());
    await input.return(undefined);
  }
  return { parallelism: workers.size, workers: workers.size, elapsed };
}
