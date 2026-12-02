// ---------------------------------------------------------------------------
// Review → Test: self-tests built from the questions in the notes (src/questions.ts).
//
//   Test home (a view of Review): what to test (kinds, PYQs only, how many, new or missed), Start test,
//   Random question, and one row per subject with its score.
//   Test screen (#study-quiz): one question at a time. True/false, MCQ and one word are marked by the app;
//   recall and answer writing show the answer and you mark yourself. Match is four pairs. A summary at the end
//   lists what you missed, with Retry missed.
// Scores and drafts reach the other devices through Drive (src/testSync.ts; study.ts runs the sync). This device's
// own answers are "study:qres"; the other devices' are "study:qres:others"; what you see is both added together.
// study.ts owns the screens and passes what this module needs (Ctx).
// ---------------------------------------------------------------------------

import { combine, type Draft } from "./testSync";
import { checkWord, FROM_LABEL, KIND_LABEL, pickTest, record, shuffle, writeMinutes, type Focus, type QKind, type QResult, type Question } from "./questions";

export interface Ctx {
  all: () => Question[]; // questions in the current area filter and search
  esc: (s: string) => string;
  show: () => void; // open the Test screen
  close: () => void; // back to Review
  openNote: (path: string, heading: string, sid?: string) => void;
  toast: (m: string) => void;
}
let ctx: Ctx;
export const initTests = (c: Ctx) => void (ctx = c);

// ---- saved state ------------------------------------------------------------------------------------------------
const RES_KEY = "study:qres";
const OPT_KEY = "study:qopts";
function load<T>(k: string, d: T): T {
  try {
    const v = JSON.parse(localStorage.getItem(k) || "null");
    return v && typeof v === "object" ? (v as T) : d;
  } catch {
    return d;
  }
}
function save(k: string, v: unknown) {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* full or private mode */
  }
}
const OTHERS_KEY = "study:qres:others";
const DRAFT_AT = "study:qdraft-at"; // question id → when its draft last changed
const DRAFT = (id: string) => `study:qdraft:${id}`;
/** This device's own answers (the only scores it shares as its own). */
const own: Record<string, QResult> = load(RES_KEY, {});
let others: Record<string, Record<string, QResult>> = load(OTHERS_KEY, {});
/** Every device's answers added together: what the Test screens show and pick from. */
export const results: Record<string, QResult> = combine(own, ...Object.values(others));
function refreshResults() {
  for (const k of Object.keys(results)) delete results[k];
  Object.assign(results, combine(own, ...Object.values(others)));
}

// ---- what the Drive sync needs (study.ts → syncTests) ------------------------------------------------------------
export const ownResults = () => own;
export function localDrafts(): Record<string, Draft> {
  const at = load<Record<string, number>>(DRAFT_AT, {});
  const out: Record<string, Draft> = {};
  for (const [id, t] of Object.entries(at)) out[id] = { t: localStorage.getItem(DRAFT(id)) || "", at: t };
  // drafts written before sync existed have no time: older than any edit made since
  for (let k = 0; k < localStorage.length; k++) {
    const key = localStorage.key(k) || "";
    const id = key.startsWith(DRAFT("")) ? key.slice(DRAFT("").length) : "";
    if (id && !out[id]) out[id] = { t: localStorage.getItem(key) || "", at: 1 };
  }
  return out;
}
/** Take the other devices' scores and the drafts that are newer on Drive. */
export function applySync(o: Record<string, Record<string, QResult>>, drafts: Record<string, Draft>, changed: string[]) {
  others = o;
  save(OTHERS_KEY, others);
  refreshResults();
  const at = load<Record<string, number>>(DRAFT_AT, {});
  for (const id of changed) {
    const d = drafts[id];
    if (!d) continue;
    try {
      if (d.t) localStorage.setItem(DRAFT(id), d.t);
      else localStorage.removeItem(DRAFT(id));
    } catch {
      /* full */
    }
    at[id] = d.at;
    // an open answer box shows the new text unless you are typing in it
    const box = document.querySelector<HTMLTextAreaElement>(`textarea[data-qdraft="${DRAFT(id)}"]`);
    if (box && document.activeElement !== box) box.value = d.t;
  }
  save(DRAFT_AT, at);
  const h = document.querySelector<HTMLElement>("[data-testhome]");
  if (h) renderTestHome(h);
}
interface Opts {
  kinds: QKind[];
  count: number;
  focus: Focus;
  pyqOnly: boolean;
}
const opts: Opts = { kinds: [], count: 20, focus: "all", pyqOnly: false, ...load<Partial<Opts>>(OPT_KEY, {}) };

let areaNames: Record<string, string> = {}; // vault folder → its short name (config "areas"), set by study.ts
export const setAreaNames = (m: Record<string, string>) => void (areaNames = m);
export function subjectOf(path: string): string {
  const p = path.split("/");
  const s = p.length > 2 ? p[1] : p.length > 1 ? p[0] : "Other";
  return (areaNames[s] || s).replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase());
}

// ---- the session -------------------------------------------------------------------------------------------------
interface Answer {
  right: boolean;
  given: string;
}
let qs: Question[] = [];
let i = 0;
let given: (Answer | null)[] = [];
let title = "Test";
let stage: "ask" | "shown" = "ask"; // shown = answer visible
let matchPick: Record<number, number> = {}; // left row → right letter index
let matchOrder: number[] = []; // display order of the right column
let timerStart = 0;
let timerId = 0;

export function startTest(list: Question[], name: string) {
  if (!list.length) return ctx.toast("No questions here with these settings.");
  qs = list;
  i = 0;
  given = list.map(() => null);
  title = name;
  begin();
  ctx.show();
  render();
}
function begin() {
  stage = "ask";
  matchPick = {};
  const q = qs[i];
  matchOrder = q?.pairs ? shuffle(q.pairs.map((_, k) => k)) : [];
  stopTimer();
}
function stopTimer() {
  clearInterval(timerId);
  timerId = 0;
  timerStart = 0;
}
function mark(right: boolean, text = "") {
  const q = qs[i];
  if (!q || given[i]) return;
  given[i] = { right, given: text };
  record(own, q.id, right);
  save(RES_KEY, own);
  refreshResults();
  stage = "shown";
  stopTimer();
  render();
}
function next() {
  if (i < qs.length) i++;
  begin();
  render();
}

const body = () => document.getElementById("study-quiz-body")!;
const opt = (k: number) => String.fromCharCode(97 + k);

function source(q: Question): string {
  const e = ctx.esc;
  const note = q.note.split("/").pop()!.replace(/\.md$/, "");
  return `<button class="linkish qz-src" data-qnote="${e(q.note)}" data-qh="${e(q.heading)}" data-qsid="${e(q.sid || "")}">${e(note)}${q.heading ? ` › ${e(q.heading)}` : ""}${q.sid ? ` · ${e(q.sid)}` : ""}</button>`;
}
function tags(q: Question): string {
  const e = ctx.esc;
  const t = [KIND_LABEL[q.kind], FROM_LABEL[q.from] || q.from, q.pyq ? `PYQ${q.year ? " " + q.year : ""}` : "", q.marks ? `${q.marks} marks` : "", subjectOf(q.note)].filter(Boolean);
  return `<div class="qz-tags">${t.map((x) => `<span>${e(x)}</span>`).join("")}</div>`;
}
const verdict = (a: Answer | null) => (a ? `<p class="qz-verdict ${a.right ? "ok" : "bad"}">${a.right ? "✓ Right" : "✗ Not quite"}</p>` : "");

function render() {
  const e = ctx.esc;
  const el = body();
  document.getElementById("study-quiz-title")!.textContent = title;
  const q = qs[i];
  if (!q) return renderSummary(el);
  const a = given[i];
  const done = given.filter(Boolean).length;
  const right = given.filter((x) => x?.right).length;
  let h = `<div class="qz-top"><span>${i + 1} of ${qs.length}</span><span>${right} right of ${done}</span></div>
    <div class="qz-bar"><i style="width:${(100 * i) / qs.length}%"></i></div>${tags(q)}`;
  const why = q.why ? `<p class="qz-why">${e(q.why)}</p>` : "";
  if (q.kind === "tf") {
    h += `<p class="qz-q">${e(q.q)}</p><div class="qz-opts qz-two">${(["T", "F"] as const)
      .map((v) => `<button class="qz-opt ${a ? (v === q.answer ? "ok" : a.given === v ? "bad" : "") : ""}" data-qtf="${v}" ${a ? "disabled" : ""}>${v === "T" ? "True" : "False"}<kbd>${v.toLowerCase()}</kbd></button>`)
      .join("")}</div>${a ? verdict(a) + `<p class="qz-ans">Answer: <b>${q.answer === "T" ? "True" : "False"}</b></p>` + why : ""}`;
  } else if (q.kind === "mcq") {
    h += `<p class="qz-q">${e(q.q)}</p><div class="qz-opts">${q
      .options!.map((o, k) => `<button class="qz-opt ${a ? (opt(k) === q.answer ? "ok" : a.given === opt(k) ? "bad" : "") : ""}" data-qmcq="${opt(k)}" ${a ? "disabled" : ""}><b>${opt(k)}</b> ${e(o)}</button>`)
      .join("")}</div>${a ? verdict(a) + why : ""}`;
  } else if (q.kind === "oneword") {
    h += `<p class="qz-kicker">Which word is this?</p><p class="qz-q">${e(q.q)}</p>
      <form class="qz-word" data-qword><input class="st-input" id="qz-input" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Type the word" ${a ? `value="${e(a.given)}" disabled` : ""}>
      ${a ? "" : `<button class="open-btn" type="submit">Check</button>`}</form>
      ${a ? verdict(a) + `<p class="qz-ans">Answer: <b>${e(q.answer)}</b></p>${a.right ? "" : `<button class="linkish" data-qfix>I was right: count it</button>`}` : `<button class="linkish" data-qgive>Show the answer</button>`}`;
  } else if (q.kind === "match") {
    const P = q.pairs!;
    h += `<p class="qz-q">${e(q.q)}</p><ol class="qz-right" type="A">${matchOrder.map((k) => `<li>${e(P[k][1])}</li>`).join("")}</ol>
      <div class="qz-match">${P.map((p, r) => {
        const pick = matchPick[r];
        const correct = matchOrder.indexOf(r);
        return `<div class="qz-mrow"><span class="qz-mleft">${e(p[0])}</span><span class="qz-mpicks">${matchOrder
          .map((_, L) => `<button class="qz-mpick ${pick === L ? "on" : ""} ${a ? (L === correct ? "ok" : pick === L ? "bad" : "") : ""}" data-qm="${r}:${L}" ${a ? "disabled" : ""} aria-label="${e(p[0])} → ${String.fromCharCode(65 + L)}">${String.fromCharCode(65 + L)}</button>`)
          .join("")}</span></div>`;
      }).join("")}</div>
      ${a ? verdict(a) : `<button class="open-btn" data-qmcheck ${Object.keys(matchPick).length < P.length ? "disabled" : ""}>Check</button>`}`;
  } else {
    // recall and answer writing: you mark yourself
    const writing = q.kind === "written";
    const min = writeMinutes(q.marks);
    const draftKey = DRAFT(q.id);
    h += `<p class="qz-q">${e(q.q)}</p>`;
    if (writing)
      h += `<div class="qz-write"><div class="qz-timer"><span id="qz-clock">${timerStart ? clock() : `${min} min`}</span>
        <button class="chip" data-qtimer>${timerStart ? "Stop" : `Start ${min}-min timer`}</button></div>
        <textarea class="st-input qz-draft" data-qdraft="${draftKey}" rows="8" placeholder="Write your answer here, or on paper. Intro → body → conclusion.">${e(localStorage.getItem(draftKey) || "")}</textarea></div>`;
    if (stage === "ask") h += `<button class="open-btn" data-qshow>${writing ? "Show the frame" : "Show the answer"}<kbd>space</kbd></button>`;
    else {
      h += q.answer
        ? `<div class="qz-model"><p class="qz-kicker">${writing ? (q.from === "model" ? "Model answer" : "Frame and hints") : "Answer"}</p>${q.answer
            .split("\n")
            .map((l) => `<p>${e(l)}</p>`)
            .join("")}</div>${why}`
        : `<p class="qz-why">No model answer in the note. ${q.why ? e(q.why) : "Check your answer against the note."}</p>`;
      h += a
        ? verdict(a)
        : `<p class="qz-kicker">How did you do?</p><div class="qz-opts qz-three">
          <button class="qz-opt" data-qself="good">${writing ? "Covered it" : "I knew it"}<kbd>1</kbd></button>
          <button class="qz-opt" data-qself="part">Partly<kbd>2</kbd></button>
          <button class="qz-opt" data-qself="miss">Missed<kbd>3</kbd></button></div>`;
    }
  }
  h += `<div class="qz-foot">${source(q)}${a ? `<button class="open-btn" data-qnext>${i + 1 < qs.length ? "Next" : "See the score"}<kbd>enter</kbd></button>` : `<button class="linkish" data-qskip>Skip</button>`}</div>`;
  el.innerHTML = h;
  if (q.kind === "oneword" && !a) (document.getElementById("qz-input") as HTMLInputElement)?.focus();
  else el.querySelector<HTMLElement>("[data-qnext]")?.focus();
}
function clock(): string {
  const s = Math.floor((Date.now() - timerStart) / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
function renderSummary(el: HTMLElement) {
  const e = ctx.esc;
  stopTimer();
  const done = given.map((a, k) => ({ a, q: qs[k] })).filter((x) => x.a);
  const right = done.filter((x) => x.a!.right).length;
  const missed = done.filter((x) => !x.a!.right);
  const pct = done.length ? Math.round((100 * right) / done.length) : 0;
  el.innerHTML = `<div class="qz-sum"><p class="qz-score"><b>${right}</b> of ${done.length} right</p>
    <div class="qz-bar big"><i style="width:${pct}%"></i></div><p class="qz-kicker">${pct}%${done.length < qs.length ? ` · ${qs.length - done.length} skipped` : ""}</p>
    <div class="qz-actions">${missed.length ? `<button class="open-btn" data-qretry>Retry the ${missed.length} missed</button>` : ""}
    <button class="open-btn ${missed.length ? "ghost" : ""}" data-qagain>New test</button><button class="linkish" data-qdone>Done</button></div>
    ${missed.length ? `<h3 class="st-h">Missed</h3>${missed.map((x) => `<div class="qz-miss"><p>${e(x.q.q.length > 220 ? x.q.q.slice(0, 217) + "…" : x.q.q)}</p>${source(x.q)}</div>`).join("")}` : ""}</div>`;
  el.querySelector<HTMLElement>(".open-btn")?.focus();
}

/** Clicks inside the Test screen and the Test home; true when handled. */
export function onTestClick(t: HTMLElement): boolean {
  const b = t.closest<HTMLElement>("[data-qtf],[data-qmcq],[data-qself],[data-qnext],[data-qskip],[data-qshow],[data-qgive],[data-qfix],[data-qm],[data-qmcheck],[data-qtimer],[data-qnote],[data-qretry],[data-qagain],[data-qdone],[data-tkind],[data-tcount],[data-tfocus],[data-tpyq],[data-tstart],[data-trandom],[data-tsubject]");
  if (!b) return false;
  const d = b.dataset;
  const q = qs[i];
  if (d.qtf && q) mark(d.qtf === q.answer, d.qtf);
  else if (d.qmcq && q) mark(d.qmcq === q.answer, d.qmcq);
  else if (d.qself) mark(d.qself === "good", d.qself);
  else if (d.qshow !== undefined) {
    stage = "shown";
    render();
  } else if (d.qgive !== undefined) mark(false, "");
  else if (d.qfix !== undefined && q) {
    // the typed word was right after all
    const r = own[q.id];
    if (r) {
      r.wrong = Math.max(0, r.wrong - 1);
      r.right++;
      r.last = true;
      save(RES_KEY, own);
      refreshResults();
    }
    given[i] = { right: true, given: given[i]?.given || "" };
    render();
  } else if (d.qm) {
    const [r, L] = d.qm.split(":").map(Number);
    matchPick[r] = L;
    render();
  } else if (d.qmcheck !== undefined && q?.pairs) {
    const ok = q.pairs.every((_, r) => matchPick[r] === matchOrder.indexOf(r));
    mark(ok, JSON.stringify(matchPick));
  } else if (d.qtimer !== undefined) {
    if (timerStart) stopTimer();
    else {
      timerStart = Date.now();
      timerId = window.setInterval(() => {
        const c = document.getElementById("qz-clock");
        if (c) c.textContent = clock();
        else stopTimer();
      }, 1000);
    }
    render();
  } else if (d.qnext !== undefined || d.qskip !== undefined) next();
  else if (d.qnote) ctx.openNote(d.qnote, d.qh || "", d.qsid || undefined);
  else if (d.qretry !== undefined) startTest(qs.filter((_, k) => given[k] && !given[k]!.right), `${title} · retry`);
  else if (d.qagain !== undefined) startTest(pick(ctx.all()), "Test");
  else if (d.qdone !== undefined) ctx.close();
  // ---- test home ----
  else if (d.tkind !== undefined) {
    const k = d.tkind as QKind | "";
    opts.kinds = !k ? [] : opts.kinds.includes(k) ? opts.kinds.filter((x) => x !== k) : [...opts.kinds, k];
    saveOpts();
  } else if (d.tcount) {
    opts.count = +d.tcount;
    saveOpts();
  } else if (d.tfocus) {
    opts.focus = d.tfocus as Focus;
    saveOpts();
  } else if (d.tpyq !== undefined) {
    opts.pyqOnly = !opts.pyqOnly;
    saveOpts();
  } else if (d.tstart !== undefined) startTest(pick(ctx.all()), "Test");
  else if (d.trandom !== undefined) startTest(pick(ctx.all(), 1), "Random question");
  else if (d.tsubject) startTest(pick(ctx.all().filter((x) => subjectOf(x.note) === d.tsubject)), d.tsubject);
  return true;
}
function saveOpts() {
  save(OPT_KEY, opts);
  const h = document.querySelector<HTMLElement>("[data-testhome]");
  if (h) renderTestHome(h);
}
const pick = (pool: Question[], count = opts.count) => pickTest(pool, results, { ...opts, count });
/** Test one note: every kind, the note's own order of subtopics shuffled, up to the chosen count. */
export const testNote = (list: Question[], name: string) => startTest(pickTest(list, results, { count: opts.count }), name);

export function onTestInput(t: HTMLElement) {
  if (t instanceof HTMLTextAreaElement && t.dataset.qdraft) {
    try {
      if (t.value) localStorage.setItem(t.dataset.qdraft, t.value);
      else localStorage.removeItem(t.dataset.qdraft);
      const at = load<Record<string, number>>(DRAFT_AT, {});
      at[t.dataset.qdraft.slice(DRAFT("").length)] = Date.now();
      save(DRAFT_AT, at);
    } catch {
      /* full */
    }
  }
}
export function onTestSubmit(f: HTMLFormElement): boolean {
  if (!f.matches("[data-qword]")) return false;
  const q = qs[i];
  const v = (f.querySelector("input") as HTMLInputElement).value;
  if (q && v.trim()) mark(checkWord(v, q.answer), v.trim());
  return true;
}
/** Keys on the Test screen: t/f, a–e, 1–3, Enter or Space for Next / Show. */
export function onTestKey(e: KeyboardEvent): boolean {
  const tgt = e.target as HTMLElement;
  if (tgt instanceof HTMLInputElement || tgt instanceof HTMLTextAreaElement) return false;
  const q = qs[i];
  const k = e.key.toLowerCase();
  const click = (sel: string) => {
    const b = body().querySelector<HTMLElement>(sel);
    if (!b || (b as HTMLButtonElement).disabled) return false;
    b.click();
    return true;
  };
  if (!q) return false;
  if ((k === "enter" || k === " ") && click("[data-qnext]")) return true;
  if (k === " " && click("[data-qshow]")) return true;
  if (q.kind === "tf" && (k === "t" || k === "f")) return click(`[data-qtf="${k.toUpperCase()}"]`);
  if (q.kind === "mcq" && /^[a-e]$/.test(k)) return click(`[data-qmcq="${k}"]`);
  if ((q.kind === "recall" || q.kind === "written") && /^[1-3]$/.test(k)) return click(`[data-qself="${["good", "part", "miss"][+k - 1]}"]`);
  return false;
}

// ---- Review → Test (the home) ------------------------------------------------------------------------------------
export function renderTestHome(el: HTMLElement) {
  const e = ctx.esc;
  el.dataset.testhome = "1";
  const pool = ctx.all();
  const chosen = pool.filter((q) => (!opts.kinds.length || opts.kinds.includes(q.kind)) && (!opts.pyqOnly || q.pyq));
  const seen = chosen.filter((q) => results[q.id]);
  const missed = seen.filter((q) => !results[q.id].last);
  const right = seen.filter((q) => results[q.id].last).length;
  if (!pool.length) {
    el.innerHTML = `<p class="st-note">No questions in these notes yet. Self-tests, MCQs, PYQ tables, Mains questions and "Words you will see" tables become questions here.</p>`;
    return;
  }
  const kinds = (Object.keys(KIND_LABEL) as QKind[]).map((k) => [k, pool.filter((q) => q.kind === k).length] as const).filter(([, n]) => n);
  const chip = (on: boolean, attr: string, label: string) => `<button class="pill ${on ? "on" : ""}" ${attr} aria-pressed="${on}">${label}</button>`;
  const subjects = new Map<string, Question[]>();
  for (const q of chosen) (subjects.get(subjectOf(q.note)) || subjects.set(subjectOf(q.note), []).get(subjectOf(q.note))!).push(q);
  el.innerHTML = `<div class="td-card hero qz-home">
      <span class="td-kicker">Test yourself</span>
      <span class="td-title">${chosen.length.toLocaleString()} questions</span>
      <span class="td-sub">${seen.length ? `${seen.length} answered · ${Math.round((100 * right) / seen.length)}% right last time · ${missed.length} to retry` : "From the self-tests, PYQs, MCQs and Mains questions in your notes"}</span>
      <div class="qz-actions"><button class="td-go qz-start" data-tstart>▶ Start test</button><button class="open-btn ghost" data-trandom>Random question</button></div>
      <div class="qz-set"><span class="qz-label">Kind</span><div class="pill-row">${chip(!opts.kinds.length, `data-tkind=""`, "All")}${kinds.map(([k, n]) => chip(opts.kinds.includes(k), `data-tkind="${k}"`, `${KIND_LABEL[k]} <small>${n}</small>`)).join("")}</div></div>
      <div class="qz-set"><span class="qz-label">Questions</span><div class="pill-row">${[10, 20, 50].map((n) => chip(opts.count === n, `data-tcount="${n}"`, String(n))).join("")}
        ${chip(opts.pyqOnly, "data-tpyq", "PYQs only")}</div></div>
      <div class="qz-set"><span class="qz-label">Which</span><div class="pill-row">${chip(opts.focus === "all", `data-tfocus="all"`, "Any")}${chip(opts.focus === "new", `data-tfocus="new"`, "Not seen")}${chip(opts.focus === "missed", `data-tfocus="missed"`, `Missed <small>${missed.length}</small>`)}</div></div>
    </div>
    <h3 class="st-h">By subject</h3>
    ${[...subjects]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([s, list]) => {
        const done = list.filter((q) => results[q.id]);
        const ok = done.filter((q) => results[q.id].last).length;
        const p = done.length ? Math.round((100 * ok) / done.length) : 0;
        return `<button class="st-row" data-tsubject="${e(s)}"><span class="st-row-main"><span class="st-row-title">${e(s)}</span>
          <span class="st-row-sub">${list.length} questions${done.length ? ` · ${done.length} answered · ${p}% right` : ""}</span>
          ${done.length ? `<span class="st-bar"><span style="width:${(100 * done.length) / list.length}%"></span></span>` : ""}</span><span class="st-chev" aria-hidden="true">›</span></button>`;
      })
      .join("")}`;
}
