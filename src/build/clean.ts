import { mkdir, open, readdir, rm, rmdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const cache = fileURLToPath(new URL("../../.cache/", import.meta.url));
const lockPath = join(cache, "build.lock");
await mkdir(cache, { recursive: true, mode: 0o700 });
const lock = await open(lockPath, "wx").catch((error: NodeJS.ErrnoException) => {
  if (error.code === "EEXIST") throw new Error("A build or clean is already running or left a lock in .cache/build.lock.");
  throw error;
});

try {
  await rm(new URL("../../dist/", import.meta.url), { recursive: true, force: true });
  for (const name of await readdir(cache)) {
    if (name !== "build.lock") await rm(join(cache, name), { recursive: true, force: true });
  }
} finally {
  await lock.close();
  await rm(lockPath, { force: true });
  await rmdir(cache).catch((error: NodeJS.ErrnoException) => {
    if (!["ENOENT", "ENOTEMPTY"].includes(error.code ?? "")) throw error;
  });
}
