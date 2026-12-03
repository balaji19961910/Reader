// ---------------------------------------------------------------------------
// Exam odds (UPSC): how likely each subtopic is to be asked, set beside how well you know it.
// The numbers come from the notes themselves: the vault's upsc_scores.py writes, under each subtopic's 🔖 ID line,
//   📈 **Exam odds** (…): PYQ cycle **24** · Prelims↔Mains **10** · current affairs **43** · **overall 27** · _from …_
// and one "📈 **Topic odds**" line per chapter note. All are 0–100, higher = more likely to be asked.
// Reader reads those lines (no extra file), joins them with your test results for the same subtopic (questions carry
// the subtopic id, `sid`) and ranks what to study next: priority = overall odds × (1 − how well you know it).
// ---------------------------------------------------------------------------

export interface Odds {
  c: number; // PYQ cycle
  pm: number; // Prelims ↔ Mains in consecutive years
  ca: number; // current affairs
  o: number; // overall
  from?: string; // the evidence line ("from Prelims 2003, 2017 · 3 dated news items")
}
export interface OddsUnit {
  sid: string; // subtopic id ("polt4-01"), or "" for a note that is one unit
  note: string; // note path
  heading: string; // the subtopic's heading, or the note's title
  odds: Odds;
}
export interface OddsChapter {
  note: string;
  title: string;
  odds: Odds; // the "Topic odds" line, or rolled up from its subtopics when the note has none
  units: OddsUnit[];
}

const NUMS = /PYQ cycle \*\*(\d+)\*\*\s*·\s*Prelims↔Mains \*\*(\d+)\*\*\s*·\s*current affairs \*\*(\d+)\*\*\s*·\s*\*\*overall (\d+)\*\*(?:\s*·\s*_([^_]+)_)?/;
const SID = /🔖\s*\*\*ID `([a-z0-9]+-\d+)`\*\*/;

function oddsOf(line: string): Odds | null {
  const m = line.match(NUMS);
  return m ? { c: +m[1], pm: +m[2], ca: +m[3], o: +m[4], from: m[5]?.trim() } : null;
}

/** The odds in one note: its subtopics' lines and its chapter ("Topic odds") line. Null when it has none. */
export function parseOdds(path: string, title: string, text: string): OddsChapter | null {
  if (!text.includes("📈")) return null;
  let heading = title;
  let sid = "";
  let topic: Odds | null = null;
  const units: OddsUnit[] = [];
  for (const line of text.split("\n")) {
    const h = line.match(/^#{2,4}\s+(.+?)\s*$/);
    if (h) {
      heading = h[1].replace(/\*\*/g, "");
      sid = "";
      continue;
    }
    const s = line.match(SID);
    if (s) sid = s[1];
    if (!line.startsWith("📈")) continue;
    const o = oddsOf(line);
    if (!o) continue;
    if (line.startsWith("📈 **Topic odds**")) topic = o;
    else if (line.startsWith("📈 **Exam odds**")) units.push({ sid, note: path, heading: sid ? heading : title, odds: o });
  }
  if (!topic && !units.length) return null;
  return { note: path, title, odds: topic || rollUp(units.map((u) => u.odds)), units };
}

/** Python's round(): a half goes to the even number (88.5 → 88), so Reader's numbers match the vault's to the point. */
export function roundEven(x: number): number {
  const f = Math.floor(x);
  const d = x - f;
  if (Math.abs(d - 0.5) > 1e-9) return Math.round(x);
  return f % 2 === 0 ? f : f + 1;
}
/** A parent's number from its children, as the vault does for a subject: ½ · the highest + ½ · the average. */
export function rollUp(list: Odds[]): Odds {
  const one = (k: "c" | "pm" | "ca" | "o") => {
    const xs = list.map((x) => x[k]);
    return xs.length ? roundEven(0.5 * Math.max(...xs) + (0.5 * xs.reduce((a, b) => a + b, 0)) / xs.length) : 0;
  };
  return { c: one("c"), pm: one("pm"), ca: one("ca"), o: one("o") };
}

export interface Known {
  total: number; // questions for it
  answered: number;
  right: number; // answered right the last time
  known: number; // 0–1: share of its questions answered right the last time
}
/** How well you know a set of questions: the share answered right the last time (unanswered counts as not known). */
export function knownOf(ids: string[], results: Record<string, { last: boolean } | undefined>): Known {
  let answered = 0;
  let right = 0;
  for (const id of ids) {
    const r = results[id];
    if (!r) continue;
    answered++;
    if (r.last) right++;
  }
  return { total: ids.length, answered, right, known: ids.length ? right / ids.length : 0 };
}

/** What to study next: high odds you do not know yet come first. 0–100. */
export const priority = (o: number, known: number) => Math.round(o * (1 - known));
export const level = (o: number) => (o >= 70 ? "High" : o >= 40 ? "Medium" : "Low");
