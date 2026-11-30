// ---------------------------------------------------------------------------
// Running practice code from Reader.
//
//   Python      Pyodide in a worker (pyWorker.ts), offline, every device
//   JavaScript  a sandboxed worker (jsWorker.ts), offline, every device
//   Java, Rust  sent to the Mac runner over the local network, when it is set up and reachable
//
// The files are the ones the Mac runner writes (server.py prepare()): your code, the practice app's own
// driver.py / driver.js and viz helper from git, and tests.json (the arguments only). The driver prints
// "@@RESULT i ns json" or "@@ERROR i message" per case; results are compared like server.py compare().
// Every local run has a hard time limit: the worker is ended when it passes.
// ---------------------------------------------------------------------------

import type { Lang, Problem, TestCase } from "./practice";

export interface Drivers {
  "driver.py"?: string;
  "driver.js"?: string;
  "viz.py"?: string;
  "viz.js"?: string;
}
export interface CaseResult {
  status: "pass" | "fail" | "error" | "notrun";
  actual?: unknown;
  expected: unknown;
  ms: number | null;
  error?: string;
  stdout: string;
}
export interface RunResult {
  ok: boolean;
  phase?: "setup" | "compile" | "time" | "run" | "remote";
  message?: string;
  results: CaseResult[];
  passed: number;
  total: number;
  wallMs?: number;
  where: "device" | "mac";
}

export const LOCAL_LANGS: Lang[] = ["python", "javascript"];
const MAX_OUT = 5_000_000; // characters of output kept from one run

// ---- comparison (server.py equal / compare) -------------------------------------------
function equal(a: unknown, b: unknown, tol = 1e-5): boolean {
  if (typeof a === "boolean" || typeof b === "boolean") return a === b;
  if (typeof a === "number" && typeof b === "number") {
    if (Number.isInteger(a) && Number.isInteger(b)) return a === b;
    return Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b));
  }
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => equal(x, b[i], tol));
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a as object).sort(), kb = Object.keys(b as object).sort();
    return ka.length === kb.length && ka.every((k, i) => k === kb[i] && equal((a as any)[k], (b as any)[k], tol));
  }
  return a === b;
}
const sortKeys = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(sortKeys) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, sortKeys((v as any)[k])])) : v;
const key = (x: unknown) => JSON.stringify(sortKeys(x));
function canon(v: unknown, deep: boolean): unknown {
  if (!Array.isArray(v)) return v;
  const items = v.map((x) => canon(x, deep));
  return deep ? items.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0)) : items;
}
export function compare(actual: unknown, expected: unknown, mode: string): boolean {
  if (mode === "unordered" && Array.isArray(actual) && Array.isArray(expected)) {
    const s = (x: unknown[]) => [...x].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
    return equal(s(actual), s(expected));
  }
  if (mode === "unordered-deep") return equal(canon(actual, true), canon(expected, true));
  return equal(actual, expected);
}

// ---- the driver's output (server.py parse_protocol) ------------------------------------
const PROTOCOL = /^@@(BEGIN|RESULT|ERROR|MEM|HEAP|PROFILE) ?(.*)$/;
export function parseProtocol(stdout: string, n: number) {
  const res = Array.from({ length: n }, () => ({ stdout: "", actual: undefined as unknown, ns: null as number | null, error: null as string | null, ran: false }));
  let cur: number | null = null;
  const loose: string[] = [];
  for (const line of stdout.split("\n")) {
    const m = line.match(PROTOCOL);
    if (!m) {
      if (cur !== null && res[cur]) res[cur].stdout += line + "\n";
      else loose.push(line);
      continue;
    }
    const [, kind, rest] = m;
    if (kind === "BEGIN") {
      cur = Number(rest);
      if (res[cur]) res[cur].ran = true;
    } else if (kind === "RESULT") {
      const a = rest.indexOf(" "), b = rest.indexOf(" ", a + 1);
      const i = Number(rest.slice(0, a));
      if (!res[i]) continue;
      res[i].ns = Number(rest.slice(a + 1, b));
      try {
        res[i].actual = JSON.parse(rest.slice(b + 1));
      } catch {
        res[i].actual = rest.slice(b + 1);
      }
      cur = null;
    } else if (kind === "ERROR") {
      const a = rest.indexOf(" ");
      const i = Number(rest.slice(0, a));
      if (!res[i]) continue;
      try {
        res[i].error = JSON.parse(rest.slice(a + 1));
      } catch {
        res[i].error = rest.slice(a + 1);
      }
      cur = null;
    }
  }
  return { res, loose: loose.join("\n").trim() };
}

function judge(p: Problem, tests: TestCase[], stdout: string, where: RunResult["where"]): RunResult {
  const { res } = parseProtocol(stdout, tests.length);
  const results: CaseResult[] = tests.map((t, i) => {
    const r = res[i];
    const ms = r.ns != null ? r.ns / 1e6 : null;
    if (!r.ran) return { status: "notrun", expected: t.expected, ms: null, stdout: r.stdout };
    if (r.error != null) return { status: "error", expected: t.expected, ms, error: r.error, stdout: r.stdout };
    if (r.ns == null) return { status: "notrun", expected: t.expected, ms: null, stdout: r.stdout };
    return { status: compare(r.actual, t.expected, p.compare) ? "pass" : "fail", actual: r.actual, expected: t.expected, ms, stdout: r.stdout };
  });
  const passed = results.filter((x) => x.status === "pass").length;
  return { ok: true, results, passed, total: tests.length, where };
}

// ---- local workers ------------------------------------------------------------------
type Kind = "py" | "js";
const workers: Partial<Record<Kind, Worker>> = {};
let jobSeq = 0;
function worker(kind: Kind): Worker {
  if (!workers[kind])
    workers[kind] = kind === "py"
      ? new Worker(new URL("./pyWorker.ts", import.meta.url), { type: "module" })
      : new Worker(new URL("./jsWorker.ts", import.meta.url), { type: "module" });
  return workers[kind]!;
}
function endWorker(kind: Kind) {
  workers[kind]?.terminate();
  delete workers[kind];
}

/** Load Python ahead of a run (a few seconds the first time). The time limit does not include this. */
export function warmPython(timeoutMs = 120000): Promise<void> {
  return new Promise((ok, fail) => {
    const w = worker("py");
    const t = setTimeout(() => {
      endWorker("py");
      fail(new Error("Python did not start in time."));
    }, timeoutMs);
    const on = (e: MessageEvent) => {
      if (!("ready" in e.data)) return;
      w.removeEventListener("message", on);
      clearTimeout(t);
      e.data.ready ? ok() : (endWorker("py"), fail(new Error(e.data.error || "Python did not start.")));
    };
    w.addEventListener("message", on);
    w.postMessage({ ping: true });
  });
}

function runInWorker(kind: Kind, files: Record<string, string>, timeoutMs: number): Promise<{ stdout: string; stderr: string; exit: number; wallMs: number } | "timeout"> {
  return new Promise((ok) => {
    const id = ++jobSeq;
    const w = worker(kind);
    const t = setTimeout(() => {
      w.removeEventListener("message", on);
      endWorker(kind); // a loop that never ends stops here
      ok("timeout");
    }, timeoutMs);
    const on = (e: MessageEvent) => {
      if (e.data?.id !== id) return;
      w.removeEventListener("message", on);
      clearTimeout(t);
      ok({ ...e.data, stdout: String(e.data.stdout).slice(0, MAX_OUT), stderr: String(e.data.stderr).slice(0, 20000) });
    };
    w.addEventListener("message", on);
    w.postMessage({ id, files });
  });
}

function outParam(p: Problem): number | null {
  return p.fn && p.fn.returns === "void" && typeof p.fn.outputParam === "number" ? p.fn.outputParam : null;
}

export async function runLocal(p: Problem, lang: Lang, code: string, drivers: Drivers, tests: TestCase[], timeoutMs = 10000): Promise<RunResult> {
  const fail = (phase: RunResult["phase"], message: string): RunResult => ({ ok: false, phase, message, results: [], passed: 0, total: tests.length, where: "device" });
  if (!p.fn) return fail("setup", "This file has no function signature, so it has no tests to run.");
  if (!tests.length) return fail("setup", "This problem has no test cases in git.");
  const args = JSON.stringify(tests.map((t) => t.args));
  const out = outParam(p);
  let files: Record<string, string>;
  let kind: Kind;
  if (lang === "python") {
    if (!drivers["driver.py"]) return fail("setup", "practice/runners/driver.py is not synced yet. Sync the notes (⚙) and try again.");
    kind = "py";
    files = {
      "solution.py": code,
      "tests.json": args,
      "driver.py": drivers["driver.py"].replace("%%FN%%", p.fn.name).replace("%%OUT%%", out === null ? "None" : String(out)).replace("%%PROFILE%%", "False"),
      ...(drivers["viz.py"] ? { "viz.py": drivers["viz.py"] } : {}),
    };
    try {
      await warmPython();
    } catch (e: any) {
      return fail("setup", e?.message || String(e));
    }
  } else if (lang === "javascript") {
    if (!drivers["driver.js"]) return fail("setup", "practice/runners/driver.js is not synced yet. Sync the notes (⚙) and try again.");
    kind = "js";
    const drv = drivers["driver.js"].replace(/%%FN%%/g, p.fn.name).replace("%%OUT%%", JSON.stringify(out)).replace("%%USERLINES%%", String(code.split("\n").length));
    files = { "solution.js": code + "\n" + drv, "tests.json": args, ...(drivers["viz.js"] ? { "viz.js": drivers["viz.js"] } : {}) };
  } else return fail("setup", "Java and Rust run on the Mac runner.");

  const r = await runInWorker(kind, files, timeoutMs);
  if (r === "timeout") return fail("time", `Stopped after ${Math.round(timeoutMs / 1000)} s (time limit). Look for a loop that never ends, or a slow algorithm.`);
  const j = judge(p, tests, r.stdout, "device");
  j.wallMs = r.wallMs;
  if (!j.results.some((x) => x.status !== "notrun") && (r.exit || r.stderr)) return fail("compile", r.stderr || "The code did not run.");
  if (r.stderr && !j.results.length) j.message = r.stderr;
  return j;
}

// ---- the Mac runner --------------------------------------------------------------------
export interface Remote {
  url: string; // http://<Mac address>:8778
  token: string;
}
export async function remoteInfo(r: Remote, timeoutMs = 4000): Promise<{ ok: boolean; langs?: string[]; message?: string }> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(r.url.replace(/\/$/, "") + "/api/remote/info", { headers: { Authorization: `Bearer ${r.token}` }, signal: ctl.signal });
    if (res.status === 401) return { ok: false, message: "The Mac runner did not accept the token." };
    if (!res.ok) return { ok: false, message: `Mac runner error ${res.status}` };
    return { ok: true, ...(await res.json()) };
  } catch (e: any) {
    return { ok: false, message: e?.name === "AbortError" ? "The Mac runner did not answer (same Wi-Fi? is it started with a token?)." : "The Mac runner cannot be reached." };
  } finally {
    clearTimeout(t);
  }
}
export async function runRemote(r: Remote, p: Problem, lang: Lang, code: string, timeoutMs = 120000): Promise<RunResult> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  const fail = (message: string): RunResult => ({ ok: false, phase: "remote", message, results: [], passed: 0, total: 0, where: "mac" });
  try {
    const res = await fetch(r.url.replace(/\/$/, "") + "/api/remote/run", {
      method: "POST",
      headers: { Authorization: `Bearer ${r.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ problem: p.id, lang, code }),
      signal: ctl.signal,
    });
    if (res.status === 401) return fail("The Mac runner did not accept the token.");
    const d = await res.json();
    if (!d.ok) return { ...fail(d.compileOutput || d.message || "The run failed on the Mac."), phase: d.phase === "compile" || d.phase === "startup" ? "compile" : "remote" };
    const results: CaseResult[] = (d.results || []).map((x: any) => ({
      status: x.status === "pass" ? "pass" : x.status === "fail" || x.status === "wrong" ? "fail" : x.status === "notrun" ? "notrun" : x.status === "time" ? "error" : "error",
      actual: x.actual,
      expected: x.expected,
      ms: typeof x.ms === "number" ? x.ms : null,
      error: x.error || (x.status === "time" ? "Time limit" : undefined),
      stdout: x.stdout || "",
    }));
    return { ok: true, results, passed: d.passed ?? results.filter((x) => x.status === "pass").length, total: d.total ?? results.length, wallMs: d.wallMs, where: "mac" };
  } catch (e: any) {
    return fail(e?.name === "AbortError" ? "The Mac runner took too long." : "The Mac runner cannot be reached.");
  } finally {
    clearTimeout(t);
  }
}
