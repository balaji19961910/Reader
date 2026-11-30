// Python runner (a Web Worker): Pyodide (CPython in WebAssembly) from the app's own /pyodide/ folder, so it works
// offline. It runs the practice app's own driver.py on the problem's tests and returns what it printed.
// The page ends this worker when the time limit passes; the next run starts a fresh one.

/// <reference lib="webworker" />
export {};

interface Job {
  id: number;
  files: Record<string, string>; // solution.py, driver.py, viz.py, tests.json
}

let py: any = null;
async function boot() {
  if (py) return py;
  const base = new URL("/pyodide/", self.location.origin).href;
  const mod = await import(/* @vite-ignore */ base + "pyodide.mjs");
  py = await mod.loadPyodide({ indexURL: base, stdout: () => {}, stderr: () => {} });
  return py;
}

const BOOT = `
import sys, os, threading
# Pyodide has no threads. driver.py runs the tests in a thread with a big stack: run it in place instead.
if not getattr(threading.Thread, "_inplace", False):
    threading.Thread.start = lambda self: self.run()
    threading.Thread.join = lambda self, timeout=None: None
    threading.Thread._inplace = True
    threading.stack_size = lambda size=0: 0
os.chdir("/home/pyodide/run")
if "/home/pyodide/run" not in sys.path:
    sys.path.insert(0, "/home/pyodide/run")
for m in ("solution", "viz", "driver"):
    sys.modules.pop(m, None)
_code = 0
try:
    exec(compile(open("driver.py", encoding="utf-8").read(), "driver.py", "exec"), {"__name__": "__main__"})
except SystemExit as e:
    _code = e.code if isinstance(e.code, int) else 1
_code
`;

self.onmessage = async (e: MessageEvent<Job | { ping: true }>) => {
  if ("ping" in e.data) {
    try {
      await boot();
      self.postMessage({ ready: true });
    } catch (err: any) {
      self.postMessage({ ready: false, error: String(err?.message || err) });
    }
    return;
  }
  const job = e.data;
  const out: string[] = [];
  const err: string[] = [];
  try {
    const p = await boot();
    p.setStdout({ batched: (s: string) => out.push(s) });
    p.setStderr({ batched: (s: string) => err.push(s) });
    const dir = "/home/pyodide/run";
    try {
      p.FS.mkdir(dir);
    } catch {
      /* exists */
    }
    for (const [name, text] of Object.entries(job.files)) p.FS.writeFile(`${dir}/${name}`, text, { encoding: "utf8" });
    const t0 = performance.now();
    const code = p.runPython(BOOT);
    self.postMessage({ id: job.id, stdout: out.join("\n"), stderr: err.join("\n"), exit: Number(code) || 0, wallMs: performance.now() - t0 });
  } catch (x: any) {
    self.postMessage({ id: job.id, stdout: out.join("\n"), stderr: (err.join("\n") + "\n" + String(x?.message || x)).trim(), exit: 1 });
  }
};
