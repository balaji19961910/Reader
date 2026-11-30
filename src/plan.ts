// ---------------------------------------------------------------------------
// Study plan from vault notes (read-only).
//
// A plan note is ordinary Markdown:
//   properties  plan-start: 2026-12-01   plan-block-days: 30      (optional: makes blocks dated)
//   ## Month 3                        → a block; "Month N" blocks get dates from the properties
//   ### Indian Economy — Ramesh Singh → a section (a book) inside the block
//   - [ ] Ch 1: … (pp. 1–14)          → an item; the page range drives "pages a day"
// An item is done when it is ticked in the note OR in any device's progress file.
// ---------------------------------------------------------------------------

export interface PlanItem {
  key: string; // stable id: note path + section + item text
  text: string;
  checked: boolean; // ticked in the note itself
  pages: number; // page count from "(pp. a–b)", 0 when none
}
export interface PlanSection {
  title: string;
  sub: string; // the first plain line under the heading (author · subject · pages)
  items: PlanItem[];
}
export interface PlanBlock {
  title: string;
  month: number | null; // N for "## Month N"
  start: number | null; // ms, local midnight
  end: number | null; // ms, last day (inclusive) at local midnight
  sections: PlanSection[];
}
export interface Plan {
  path: string;
  title: string;
  blockDays: number | null;
  start: number | null;
  blocks: PlanBlock[];
}
export interface Holiday {
  date: string; // YYYY-MM-DD
  name: string;
  type: string;
}

const DAY = 86400000;

export function hashKey(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

/** Local midnight of a YYYY-MM-DD date (or of a timestamp). */
export function dayStart(d: string | number | Date): number {
  if (typeof d === "string") {
    const [y, m, dd] = d.split("-").map(Number);
    return new Date(y, m - 1, dd).getTime();
  }
  const x = new Date(d);
  return new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
}
const addDays = (t: number, n: number) => {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).getTime(); // DST-safe
};
export const daysBetween = (a: number, b: number) => Math.round((dayStart(b) - dayStart(a)) / DAY);

function prop(fm: string, name: string): string | null {
  const m = fm.match(new RegExp(`^${name}:\\s*["']?([^"'\\n]+?)["']?\\s*$`, "m"));
  return m ? m[1] : null;
}

export function parsePlan(path: string, text: string): Plan {
  const fmm = text.match(/^---\n([\s\S]*?)\n---\n/);
  const fm = fmm?.[1] || "";
  const body = fmm ? text.slice(fmm[0].length) : text;
  const startS = prop(fm, "plan-start");
  const daysS = prop(fm, "plan-block-days");
  const start = startS && /^\d{4}-\d{2}-\d{2}$/.test(startS) ? dayStart(startS) : null;
  const blockDays = daysS && Number(daysS) > 0 ? Math.round(Number(daysS)) : null;
  const plan: Plan = { path, title: body.match(/^# (.+)$/m)?.[1].trim() || path.split("/").pop()!.replace(/\.md$/, ""), blockDays, start, blocks: [] };

  let block: PlanBlock | null = null;
  let sec: PlanSection | null = null;
  let inFence = false;
  const ensure = () => {
    if (!block) plan.blocks.push((block = { title: "", month: null, start: null, end: null, sections: [] }));
    if (!sec) block.sections.push((sec = { title: "", sub: "", items: [] }));
    return sec;
  };
  for (const line of body.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (inFence) continue;
    const h2 = line.match(/^## (.+)$/);
    if (h2) {
      const title = h2[1].trim();
      const month = Number(title.match(/^Month (\d+)\b/i)?.[1]) || null;
      let bs: number | null = null,
        be: number | null = null;
      if (month && start != null && blockDays) {
        bs = addDays(start, (month - 1) * blockDays);
        be = addDays(bs, blockDays - 1);
      }
      plan.blocks.push((block = { title, month, start: bs, end: be, sections: [] }));
      sec = null;
      continue;
    }
    const h3 = line.match(/^#{3,6} (.+)$/);
    if (h3) {
      if (!block) ensure();
      block!.sections.push((sec = { title: h3[1].trim(), sub: "", items: [] }));
      continue;
    }
    const t = line.match(/^\s*[-*+] \[([ xX])\] (.+)$/);
    if (t) {
      const s = ensure();
      const text = t[2].trim();
      const pp = text.match(/\(pp?\.\s*(\d+)\s*[–-]\s*(\d+)\)/);
      s.items.push({
        key: hashKey(`${path}\n${block!.title}\n${s.title}\n${text}`),
        text,
        checked: t[1] !== " ",
        pages: pp ? Math.max(1, Number(pp[2]) - Number(pp[1]) + 1) : 0,
      });
      continue;
    }
    if (sec && !sec.sub && !sec.items.length && line.trim() && !line.startsWith(">") && !line.startsWith("|"))
      sec.sub = line.trim().replace(/^\*(.+?)\*/, "$1");
  }
  // drop headings without items (intro text, "Related" …)
  for (const b of plan.blocks) b.sections = b.sections.filter((s) => s.items.length);
  plan.blocks = plan.blocks.filter((b) => b.sections.length);
  return plan;
}

export function parseHolidays(text: string): Holiday[] {
  const out: Holiday[] = [];
  for (const m of text.matchAll(/^\|\s*(\d{4}-\d{2}-\d{2})\s*\|\s*([^|]+?)\s*\|\s*([^|]*?)\s*\|/gm))
    out.push({ date: m[1], name: m[2], type: m[3] || "" });
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

export type DoneFn = (it: PlanItem) => boolean;

export interface SectionToday {
  block: PlanBlock;
  section: PlanSection;
  next: PlanItem | null; // first item not done
  done: number;
  total: number;
  pagesLeft: number;
  pagesPerDay: number; // 0 when the section has no page ranges or nothing is left
  behindPages: number; // > 0 when fewer pages are done than the calendar expects by today
}
export interface Today {
  day: number; // local midnight
  block: PlanBlock | null; // the dated block that contains today
  dayOfBlock: number; // 1-based
  daysLeft: number; // including today
  sections: SectionToday[];
  notStarted: boolean; // today is before the plan's first block
  ended: boolean; // after the last block
  catchUp: { block: PlanBlock; left: number }[]; // earlier blocks with items not done
}

export function sectionState(block: PlanBlock, s: PlanSection, done: DoneFn, day: number): SectionToday {
  const total = s.items.length;
  const doneItems = s.items.filter(done);
  const pagesAll = s.items.reduce((a, i) => a + i.pages, 0);
  const pagesDone = doneItems.reduce((a, i) => a + i.pages, 0);
  const pagesLeft = pagesAll - pagesDone;
  let pagesPerDay = 0,
    behindPages = 0;
  if (block.start != null && block.end != null && pagesAll) {
    const len = daysBetween(block.start, block.end) + 1;
    const left = Math.max(1, daysBetween(day, block.end) + 1);
    pagesPerDay = pagesLeft ? Math.ceil(pagesLeft / Math.min(len, left)) : 0;
    const elapsed = Math.min(len, Math.max(0, daysBetween(block.start, day))); // whole days before today
    behindPages = Math.max(0, Math.round((pagesAll * elapsed) / len) - pagesDone);
  }
  return { block, section: s, next: s.items.find((i) => !done(i)) || null, done: doneItems.length, total, pagesLeft, pagesPerDay, behindPages };
}

export function today(plan: Plan, done: DoneFn, now = Date.now()): Today {
  const day = dayStart(now);
  const dated = plan.blocks.filter((b) => b.start != null && b.end != null);
  const block = dated.find((b) => b.start! <= day && day <= b.end!) || null;
  const notStarted = !!dated.length && day < dated[0].start!;
  const ended = !!dated.length && day > dated[dated.length - 1].end!;
  const catchUp = dated
    .filter((b) => b.end! < day)
    .map((b) => ({ block: b, left: b.sections.reduce((a, s) => a + s.items.filter((i) => !done(i)).length, 0) }))
    .filter((x) => x.left);
  const shown = block || (notStarted ? dated[0] : null);
  return {
    day,
    block,
    dayOfBlock: block ? daysBetween(block.start!, day) + 1 : 0,
    daysLeft: block ? daysBetween(day, block.end!) + 1 : 0,
    sections: shown ? shown.sections.map((s) => sectionState(shown, s, done, block ? day : shown.start!)) : [],
    notStarted,
    ended,
    catchUp,
  };
}

export function counts(plan: Plan, done: DoneFn): { done: number; total: number } {
  let d = 0,
    t = 0;
  for (const b of plan.blocks) for (const s of b.sections) for (const i of s.items) (t++, done(i) && d++);
  return { done: d, total: t };
}
