// ---------------------------------------------------------------------------
// Flashcards in the Spaced Repetition plugin's format, reviewed in the app.
//
// A note is a deck when its tags include "flashcards" (flashcards/gs2 → deck "gs2").
// Cards:  question::answer   ·   question:::answer (both ways)
//         multi-line:  question lines / "?" / answer lines   ("??" = both ways)
// The plugin's review marks (<!--SR:!2026-11-02,3,250-->) seed the schedule;
// after that, Reader keeps its own schedule on the device and never edits notes.
// ---------------------------------------------------------------------------

export interface Card {
  id: string;
  deck: string;
  note: string; // note path
  heading: string; // nearest heading above the card
  front: string;
  back: string;
  seed?: { due: number; interval: number; ease: number };
}
export interface Sched {
  due: number; // ms
  interval: number; // days
  ease: number; // 130 … 350, like the plugin
  reps: number;
  at?: number; // when it was last reviewed (ms); the newest review wins when devices merge
}

const KEY = "study:cards";
const DAY = 86400000;

function hash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

export function deckOf(text: string): string | null {
  const fm = text.match(/^---\n([\s\S]*?)\n---\n/)?.[1] || "";
  const tags = [...fm.matchAll(/flashcards(?:\/([\w-]+))?/g), ...text.matchAll(/(?:^|\s)#flashcards(?:\/([\w-]+))?/g)];
  if (!tags.length) return null;
  return tags.find((t) => t[1])?.[1] || "default";
}

const SR = /<!--SR:!(\d{4}-\d{2}-\d{2}),(\d+),(\d+)-->/;

export function parseCards(path: string, text: string): Card[] {
  const deck = deckOf(text);
  if (!deck) return [];
  const body = text.replace(/^---\n[\s\S]*?\n---\n/, "");
  const lines = body.split("\n");
  const out: Card[] = [];
  let heading = "";
  let fence = false;
  const add = (front: string, back: string, srLine: string | undefined, both: boolean) => {
    front = front.trim();
    back = back.replace(SR, "").trim();
    if (!front || !back) return;
    const m = srLine?.match(SR);
    const seed = m ? { due: Date.parse(m[1]), interval: +m[2], ease: +m[3] } : undefined;
    out.push({ id: hash(path + "\0" + front), deck, note: path, heading, front, back, seed });
    if (both) out.push({ id: hash(path + "\0" + back + "\0r"), deck, note: path, heading, front: back, back: front });
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (fence) continue;
    const h = line.match(/^#{1,6}\s+(.*)$/);
    if (h) {
      heading = h[1].trim();
      continue;
    }
    // single line (not in tables, callouts or code)
    if (!/^\s*[|>`]/.test(line) && line.replace(/`[^`]*`/g, "").includes("::")) {
      const rev = line.match(/^(.+?):::(.+)$/);
      const one = !rev && line.match(/^(.+?[^:])::([^:].*)$/);
      const m = rev || one;
      if (m && !/^[a-z_][a-z0-9_-]*$/.test(m[1].trim()) /* skip Dataview fields like status:: */) {
        add(m[1].replace(/^\s*[-*]\s+/, ""), m[2], lines[i + 1]?.match(SR) ? lines[i + 1] : m[2], !!rev);
        continue;
      }
    }
    // multi-line: lines above "?" (back to a blank line) / lines below (to a blank line)
    if (line.trim() === "?" || line.trim() === "??") {
      let a = i - 1;
      while (a >= 0 && lines[a].trim()) a--;
      let b = i + 1;
      while (b < lines.length && lines[b].trim() && !SR.test(lines[b])) b++;
      add(lines.slice(a + 1, i).join("\n"), lines.slice(i + 1, b).join("\n"), lines[b], line.trim() === "??");
      i = b;
    }
  }
  return out;
}

// ---- schedule (the plugin's SM-2 variant) ----------------------------------------------
let store: Record<string, Sched> | null = null;
function load(): Record<string, Sched> {
  if (!store) {
    try {
      store = JSON.parse(localStorage.getItem(KEY) || "{}");
    } catch {
      store = {};
    }
  }
  return store!;
}
const save = () => {
  try {
    localStorage.setItem(KEY, JSON.stringify(store));
  } catch {
    /* storage full: keep in memory */
  }
};

export function schedOf(c: Card): Sched | null {
  const s = load()[c.id];
  if (s) return s;
  return c.seed ? { ...c.seed, reps: 1 } : null;
}

export const isDue = (c: Card, now = Date.now()) => {
  const s = schedOf(c);
  return !s || s.due <= now;
};
export const isNew = (c: Card) => !schedOf(c);

export type Grade = "again" | "hard" | "good" | "easy";

/** Next schedule for a grade (pure, for tests). */
export function next(s: Sched | null, g: Grade, now = Date.now()): Sched {
  let { interval, ease, reps } = s || { interval: 0, ease: 250, reps: 0 };
  if (g === "again") {
    return { due: now + 10 * 60000, interval: 0, ease: Math.max(130, ease - 20), reps: 0 };
  }
  if (g === "hard") ease = Math.max(130, ease - 15);
  if (g === "easy") ease = Math.min(350, ease + 15);
  const mult = g === "hard" ? 1.2 : g === "good" ? ease / 100 : (ease / 100) * 1.3;
  interval = reps === 0 ? (g === "hard" ? 1 : g === "good" ? 1 : 4) : Math.max(interval + 1, Math.round(interval * mult));
  return { due: now + interval * DAY, interval, ease, reps: reps + 1 };
}

export function grade(c: Card, g: Grade, now = Date.now()) {
  load()[c.id] = { ...next(schedOf(c), g, now), at: now };
  save();
}

/** Due cards first (oldest due first), then new cards in note order. */
export function queue(cards: Card[], newLimit = 20): Card[] {
  const now = Date.now();
  const due = cards.filter((c) => !isNew(c) && isDue(c, now)).sort((a, b) => schedOf(a)!.due - schedOf(b)!.due);
  const fresh = cards.filter(isNew).slice(0, newLimit);
  return [...due, ...fresh];
}

export function allSchedules(): Record<string, Sched> {
  return { ...load() };
}

/** Take another device's schedules where its review is newer. Returns how many changed. */
export function mergeSchedules(other: Record<string, Sched>): number {
  const mine = load();
  let n = 0;
  for (const [id, s] of Object.entries(other || {})) {
    if (!s || typeof s.due !== "number") continue;
    const m = mine[id];
    if (!m || (s.at || 0) > (m.at || 0)) {
      mine[id] = s;
      n++;
    }
  }
  if (n) save();
  return n;
}
