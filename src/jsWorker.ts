// JavaScript runner (a Web Worker): runs your code with the practice app's own driver.js. The worker has no page,
// no storage and no network (fetch, XMLHttpRequest, WebSocket and importScripts are removed before your code runs).
// The page ends the worker when the time limit passes.

/// <reference lib="webworker" />
export {};

interface Job {
  id: number;
  files: Record<string, string>; // solution.js (your code + driver), viz.js, tests.json
}

for (const k of ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "importScripts", "indexedDB", "caches", "BroadcastChannel"])
  try {
    Object.defineProperty(self, k, { value: undefined, configurable: false, writable: false });
  } catch {
    /* not every name exists everywhere */
  }

self.onmessage = (e: MessageEvent<Job>) => {
  const job = e.data;
  const out: string[] = [];
  const err: string[] = [];
  const fmt = (a: unknown[]) => a.map((x) => (typeof x === "string" ? x : (() => { try { return JSON.stringify(x); } catch { return String(x); } })())).join(" ");
  const cons = { log: (...a: unknown[]) => out.push(fmt(a)), info: (...a: unknown[]) => out.push(fmt(a)), warn: (...a: unknown[]) => err.push(fmt(a)), error: (...a: unknown[]) => err.push(fmt(a)) };
  const proc: any = {
    env: {},
    exitCode: 0,
    on: () => {},
    hrtime: { bigint: () => BigInt(Math.round(performance.now() * 1e6)) },
    memoryUsage: () => ({ heapUsed: 0, heapTotal: 0, rss: 0, external: 0 }),
  };
  const cache: Record<string, unknown> = {};
  const fsShim = {
    readFileSync: (f: string) => {
      const name = String(f).replace(/^\.\//, "");
      if (name in job.files) return job.files[name];
      throw new Error(`ENOENT: ${f}`);
    },
    writeFileSync: () => {},
    appendFileSync: () => {},
    existsSync: (f: string) => String(f).replace(/^\.\//, "") in job.files,
  };
  const req = (m: string): unknown => {
    if (m === "fs") return fsShim;
    const name = m.replace(/^\.\//, "").replace(/\.js$/, "") + ".js";
    if (name in cache) return cache[name];
    if (!(name in job.files)) throw new Error(`Cannot find module '${m}' (only fs and ./viz are available in the app)`);
    const mod = { exports: {} as any };
    cache[name] = mod.exports;
    new Function("require", "process", "console", "module", "exports", job.files[name])(req, proc, cons, mod, mod.exports);
    cache[name] = mod.exports;
    return mod.exports;
  };
  const t0 = performance.now();
  try {
    new Function("require", "process", "console", "module", "exports", job.files["solution.js"])(req, proc, cons, { exports: {} }, {});
  } catch (x: any) {
    err.push(String(x?.stack || x));
    proc.exitCode = 1;
  }
  self.postMessage({ id: job.id, stdout: out.join("\n"), stderr: err.join("\n"), exit: proc.exitCode || 0, wallMs: performance.now() - t0 });
};
