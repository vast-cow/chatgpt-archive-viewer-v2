import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdir, readdir, stat } from "node:fs/promises";
import { delimiter, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { addAbortListener } from "node:events";
import type { search } from "../../site.config.ts";

export type SearchConfig = typeof search;
type BrowserName = keyof SearchConfig["browsers"];
export type Browser = { executable: string } & (
  { name: Exclude<BrowserName, "webkitgtk"> } | { name: "webkitgtk"; xvfb: string }
);

const commands: Record<BrowserName, string[]> = {
  chrome: ["google-chrome", "google-chrome-stable"],
  chromium: ["chromium", "chromium-browser"],
  firefox: ["firefox"],
  webkitgtk: ["MiniBrowser"],
};
export const searchBrowserNames = Object.keys(commands) as BrowserName[];

async function executable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK);
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function findCommand(command: string, signal?: AbortSignal) {
  const paths = command.includes("/") ? [resolve(command)] :
    (process.env.PATH ?? "").split(delimiter).map((directory) => resolve(directory, command));
  for (const path of paths) {
    signal?.throwIfAborted();
    if (await executable(path)) return path;
  }
}

async function findMiniBrowser(signal?: AbortSignal) {
  for (const root of ["/usr/libexec", "/usr/lib", "/usr/lib64", "/usr/local/libexec", "/usr/local/lib"]) {
    signal?.throwIfAborted();
    const directories = await readdir(root).catch(() => []);
    for (const parent of [root, ...directories.filter((name) => name.includes("-linux-")).map((name) => join(root, name))]) {
      for (const api of ["webkitgtk-6.0", "webkit2gtk-4.1", "webkit2gtk-4.0"]) {
        signal?.throwIfAborted();
        const path = join(parent, api, "MiniBrowser");
        if (await executable(path)) return path;
      }
    }
  }
}

export async function findBrowsers(config: SearchConfig, signal?: AbortSignal) {
  const enabled = searchBrowserNames.filter((name) => config.browsers[name] !== false);
  if (!enabled.length) throw new Error("All search browsers are disabled. Enable at least one browser.");
  const browsers: Browser[] = [];
  const missing: string[] = [];
  for (const name of enabled) {
    const setting = config.browsers[name];
    let path: string | undefined;
    if (typeof setting === "string") {
      path = setting && await findCommand(setting, signal);
    } else {
      for (const command of commands[name]) {
        path = await findCommand(command, signal);
        if (path) break;
      }
      if (!path && name === "webkitgtk") path = await findMiniBrowser(signal);
    }
    if (!path) {
      const expected = typeof setting === "string" ? JSON.stringify(setting) : commands[name].join(" or ");
      missing.push(`${name} (${expected} is missing or cannot be executed)`);
    }
    if (name === "webkitgtk") {
      const xvfb = await findCommand("Xvfb", signal);
      if (!xvfb) missing.push("Xvfb (required by webkitgtk)");
      if (xvfb && path) browsers.push({ name, executable: path, xvfb });
    } else if (path) {
      browsers.push({ name, executable: path });
    }
  }
  if (missing.length) {
    throw new Error(`Missing search browser requirements: ${missing.join(", ")}.\n` +
      "In site.config.ts, set search.browsers entries to executable paths or false to disable them. " +
      "To use WebKitGTK, make Xvfb available on PATH.");
  }
  return browsers;
}

function start(command: string, args: string[], env: NodeJS.ProcessEnv, displayPipe = false) {
  const child = spawn(command, args, {
    env, detached: true, stdio: displayPipe ? ["ignore", "pipe", "pipe", "pipe"] : ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout!.setEncoding("utf8").on("data", (chunk: string) => { stdout = (stdout + chunk).slice(-8192); });
  child.stderr!.setEncoding("utf8").on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-8192); });
  const exited = new Promise<string>((resolve) => {
    child.once("error", (error) => resolve(error.message));
    child.once("exit", (code, signal) => resolve(signal ?? `exit code ${code}`));
  });
  const closed = new Promise<number | null>((resolve) => child.once("close", resolve));

  function kill(signal: NodeJS.Signals) {
    if (!child.pid) return;
    try {
      // Include renderer, network and wrapper processes that inherit this process group.
      process.kill(-child.pid, signal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  }

  return {
    display: child.stdio[3],
    stdout: () => stdout,
    failure: (reason: string) => new Error(stderr.trim() ? `${reason}\n${stderr.trim()}` : reason),
    exited, closed,
    async stop() {
      kill("SIGTERM");
      await Promise.race([closed, delay(250)]);
      kill("SIGKILL");
      await closed;
    },
  };
}

type RunningProcess = ReturnType<typeof start>;

export type VisitBrowser = <T>(url: string, result: Promise<T>, deadline?: number | null) => Promise<T>;

async function withDeadline<T>(signal: AbortSignal, duration: number | null, task: Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const timeout = duration === null ? undefined : AbortSignal.timeout(duration);
  const stop = timeout ? AbortSignal.any([signal, timeout]) : signal;
  let listener: ReturnType<typeof addAbortListener> | undefined;
  try {
    return await Promise.race([task, new Promise<never>((_, reject) => {
      listener = addAbortListener(stop, () =>
        reject(timeout?.aborted ? new Error(`Timed out after ${duration} ms.`) : signal.reason));
    })]);
  } finally {
    listener?.[Symbol.dispose]();
  }
}

async function whileRunning<T>(running: RunningProcess, description: string, work: Promise<T>): Promise<T> {
  return Promise.race([work, running.exited.then((status) => {
    throw running.failure(`${description} exited before returning a result (${status}).`);
  })]);
}

export async function withBrowser<T>(
  browser: Browser, profile: string, timeout: number, signal: AbortSignal,
  task: (session: { version: string; visit: VisitBrowser }) => Promise<T>,
): Promise<T> {
  const { name, executable: path } = browser;
  const env = {
    ...process.env,
    XDG_CACHE_HOME: join(profile, "cache"),
    XDG_CONFIG_HOME: join(profile, "config"),
    XDG_DATA_HOME: join(profile, "data"),
  };
  let display: RunningProcess | undefined;
  try {
    signal.throwIfAborted();
    await mkdir(profile, { recursive: true });
    signal.throwIfAborted();
    if (name === "webkitgtk") {
      display = start(browser.xvfb, ["-displayfd", "3", "-screen", "0", "1024x768x24", "-nolisten", "tcp"], env, true);
      const ready = new Promise<string>((resolve, reject) => {
        let number = "";
        display!.display!.on("data", (chunk: Buffer) => {
          number += chunk.toString();
          if (!number.includes("\n")) return;
          if (/^\d+\n$/.test(number)) resolve(`:${number.trim()}`);
          else reject(new Error("Xvfb returned an invalid display number."));
        });
      });
      Object.assign(env, { DISPLAY: await withDeadline(signal, timeout, whileRunning(display, "Xvfb", ready)), GDK_BACKEND: "x11" });
    }

    // The command-line version probe does not open a page or a browsing session.
    signal.throwIfAborted();
    const probe = start(path, ["--version"], env);
    let version: string;
    try {
      const status = await withDeadline(signal, timeout, probe.closed);
      version = probe.stdout().trim();
      if (status !== 0 || !/\d+\.\d+/.test(version)) {
        throw probe.failure(`Could not read the browser version (${await probe.exited}).`);
      }
    } finally {
      await probe.stop();
    }

    return await task({
      version,
      async visit(url, result, deadline = timeout) {
        signal.throwIfAborted();
        let args: string[];
        switch (name) {
          case "chrome":
          case "chromium":
            args = ["--headless", "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
              "--disable-dev-shm-usage", "--disable-breakpad", "--disable-crash-reporter",
              `--user-data-dir=${profile}`, url];
            break;
          case "firefox":
            args = ["--headless", "--no-remote", "--profile", profile, url];
            break;
          case "webkitgtk":
            args = ["--private", url];
            break;
        }
        const running = start(path, args, env);
        try {
          const visit = whileRunning(running, name, result);
          return await withDeadline(signal, deadline, display ? whileRunning(display, "Xvfb", visit) : visit);
        } finally {
          await running.stop();
        }
      },
    });
  } catch (error) {
    throw new Error(`${name} (${path}): ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  } finally {
    await display?.stop();
  }
}
