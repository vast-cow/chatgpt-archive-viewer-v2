import { readdir, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { cache, output, runBuildOperation } from "./operation.ts";

await runBuildOperation("Clean", async (signal) => {
  await rm(output, { recursive: true, force: true });
  const linux = process.platform === "linux";
  for (const name of await readdir(cache)) {
    signal.throwIfAborted();
    if (linux || name !== "build.lock") await rm(join(cache, name), { recursive: true, force: true });
  }
  if (linux) await rmdir(cache);
});
