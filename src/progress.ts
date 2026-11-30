// ---------------------------------------------------------------------------
// Progress in git: one file per device, <progress folder>/<device>.md.
//
// The file has a summary for people and Dataview (properties + lists) and the full data in a ```json block.
// A device writes only its own file and never edits a note, so git never merges anything.
// Reading merges every device's file per key: the newest change wins (plan ticks by `at`, audio positions by
// `updated`, card schedules by `at`).
// ---------------------------------------------------------------------------

import type { Sched } from "./flashcards";

export interface Tick {
  done: boolean;
  at: number; // ms
}
export interface AudioPos {
  t: number;
  dur: number;
  updated: number;
  finished?: number;
}
export interface ProgressData {
  v: 1;
  device: string;
  updated: number;
  plan: Record<string, Tick>;
  audio: Record<string, AudioPos>;
  cards: Record<string, Sched>;
  books?: Record<string, BookProgress>; // EPUB/PDF reading state per book id (sync.ts BookState)
}
/** The part of a book's state that travels in git (sync.ts BookState). */
export interface BookProgress {
  title?: string;
  progress?: number;
  updatedAt: number;
  [k: string]: unknown;
}

const TICKS = "study:plan";
const DEVICE = "progress:device";

export function deviceName(): string {
  const saved = localStorage.getItem(DEVICE);
  if (saved) return saved;
  const ua = navigator.userAgent;
  return /Android/i.test(ua) ? "phone" : /iPad|iPhone/i.test(ua) ? "ipad" : /Mac/i.test(ua) ? "mac" : "web";
}
/** File-name-safe device name: lowercase letters, digits and "-". */
export const cleanDevice = (s: string) =>
  s.toLowerCase().trim().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "device";
export function setDeviceName(s: string) {
  localStorage.setItem(DEVICE, cleanDevice(s));
}

// ---- plan ticks on this device ---------------------------------------------------
let ticks: Record<string, Tick> | null = null;
export function localTicks(): Record<string, Tick> {
  if (!ticks) {
    try {
      ticks = JSON.parse(localStorage.getItem(TICKS) || "{}");
    } catch {
      ticks = {};
    }
  }
  return ticks!;
}
const saveTicks = () => {
  try {
    localStorage.setItem(TICKS, JSON.stringify(ticks));
  } catch {
    /* storage full: keep in memory */
  }
};
export function setTick(key: string, done: boolean, at = Date.now()) {
  localTicks()[key] = { done, at };
  saveTicks();
}
/** Merge other devices' ticks into this device's: the newest wins. Returns how many changed. */
export function mergeTicks(other: Record<string, Tick>): number {
  const mine = localTicks();
  let n = 0;
  for (const [k, t] of Object.entries(other || {}))
    if (t && typeof t.at === "number" && (!mine[k] || t.at > mine[k].at)) {
      mine[k] = { done: !!t.done, at: t.at };
      n++;
    }
  if (n) saveTicks();
  return n;
}

// ---- the file ------------------------------------------------------------------------
export function parseProgress(text: string): ProgressData | null {
  const m = text.match(/```json\n([\s\S]*?)\n```/);
  if (!m) return null;
  try {
    const d = JSON.parse(m[1]);
    if (d?.v !== 1 || typeof d.device !== "string") return null;
    return { v: 1, device: d.device, updated: d.updated || 0, plan: d.plan || {}, audio: d.audio || {}, cards: d.cards || {}, books: d.books || {} };
  } catch {
    return null;
  }
}

export interface Labels {
  tick(key: string): string | null; // "Ch 3: Salient Features … — Indian Polity — Laxmikanth (Part 1)"
  track(id: string): string | null; // "Polity Ch 1 · Ava · spoken"
}

const day = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** The data without its time stamp, to see whether anything changed since the last write. */
export const fingerprint = (d: ProgressData) => JSON.stringify({ ...d, updated: 0 });

export function renderProgress(d: ProgressData, L: Labels): string {
  const ticked = Object.entries(d.plan).filter(([, t]) => t.done).sort((a, b) => b[1].at - a[1].at);
  const finished = Object.entries(d.audio).filter(([, p]) => p.finished).sort((a, b) => b[1].finished! - a[1].finished!);
  const listening = Object.entries(d.audio)
    .filter(([, p]) => !p.finished && p.t > 30)
    .sort((a, b) => b[1].updated - a[1].updated)
    .slice(0, 10);
  const reviewed = Object.values(d.cards).filter((s) => s.reps > 0 || s.at).length;
  const reading = Object.values(d.books || {}).filter((b) => (b.progress ?? 0) > 0).sort((a, b) => b.updatedAt - a.updatedAt);
  const line = (s: string | null) => (s || "(no longer in the vault)").replace(/[\[\]|]/g, " ").replace(/\s+/g, " ").trim();
  const L1 = [
    "---",
    `device: ${d.device}`,
    `updated: ${new Date(d.updated).toISOString()}`,
    `plan_done: ${ticked.length}`,
    `chapters_finished: ${finished.length}`,
    `cards_reviewed: ${reviewed}`,
    `books_reading: ${reading.length}`,
    "tags: [progress]",
    "---",
    "",
    `# Progress — ${d.device}`,
    "",
    "↑ [[00 Progress|Progress]]",
    "",
    `Written by Reader on the device **${d.device}**. Do not edit: the device overwrites this file. Last saved ${new Date(d.updated).toLocaleString("en-GB")}.`,
    "",
    `## Plan chapters ticked in Reader (${ticked.length})`,
    "",
    ...(ticked.length ? ticked.map(([k, t]) => `- ${day(t.at)} · ${line(L.tick(k))}`) : ["None yet."]),
    "",
    `## Audio finished (${finished.length})`,
    "",
    ...(finished.length ? finished.map(([id, p]) => `- ${day(p.finished!)} · ${line(L.track(id))}`) : ["None yet."]),
    "",
    "## Listening now",
    "",
    ...(listening.length ? listening.map(([id, p]) => `- ${line(L.track(id))} · ${mmss(p.t)} of ${mmss(p.dur)}`) : ["Nothing in progress."]),
    "",
    `## Reading (${reading.length})`,
    "",
    ...(reading.length ? reading.slice(0, 30).map((b) => `- ${line(String(b.title || "Untitled"))} · ${Math.round((b.progress || 0) * 100)}%`) : ["No books opened yet."]),
    "",
    `## Flashcards`,
    "",
    `${reviewed} cards have a review schedule on this device.`,
    "",
    "## Data",
    "",
    "Read by Reader on every device. One line per entry, so a git diff stays small.",
    "",
    "```json",
    jsonLines(d),
    "```",
    "",
  ];
  return L1.join("\n");
}

/** Pretty enough for diffs: one entry per line inside each map. */
function jsonLines(d: ProgressData): string {
  const map = (o: Record<string, unknown>) => {
    const ks = Object.keys(o).sort();
    return ks.length ? "{\n" + ks.map((k) => `    ${JSON.stringify(k)}: ${JSON.stringify(o[k])}`).join(",\n") + "\n  }" : "{}";
  };
  return `{\n  "v": 1,\n  "device": ${JSON.stringify(d.device)},\n  "updated": ${d.updated},\n  "plan": ${map(d.plan)},\n  "audio": ${map(d.audio)},\n  "cards": ${map(d.cards)},\n  "books": ${map(d.books || {})}\n}`;
}
