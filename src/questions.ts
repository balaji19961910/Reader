// ---------------------------------------------------------------------------
// Questions for the Test screen, read from the notes (pure: no DOM; tested in scripts/test-questions.mts).
//
// The notes already hold many kinds of question, written by the chapter and topic skills. Each box is read by
// its title:
//   ✅ Quick self-test            numbered statements + "**Answers:** 1 T — why · 2 F — why"     → true/false
//   Fact traps                    table: Statement | True/False (✅ ❌) | Why                       → true/false
//   🎯 Prelims — what they ask    "**Likely statement:** "…" → **False** — why"                   → true/false
//   Twelve MCQs (… check 8.2)     numbered "… (a) … (b) …", answers in the box named 8.2          → MCQ
//   Questions that hook … news    "**Prelims-style:** … (a) … *Answer: (c).*", "**Mains (10 m):**" → MCQ / writing
//   Prelims PYQs                  table: Year | Question | Answer | …                              → recall (PYQ)
//   Mains / optional PYQs         table: Year | Question | Marks | …                               → writing (PYQ)
//   🎯 PYQs — what they asked     "**PYQ Paper I 2021 (20 m):** question → **frame**"              → writing (PYQ)
//   Twisted Mains questions       numbered questions                                               → writing
//   Ten questions with hints      table: # | Question | Marks | Hints                             → writing
//   ✍️ Mains — how to write it    "**Likely asks:** "…" · "…"" + Frame / Keywords / Ready line     → writing
//   Model answer skeleton — "…"   the question in the title, the skeleton in the box              → writing
//   "Why" questions               table: Why…? | Because…                                         → recall
//   The dimension wheel           table: Dimension | Question | Short answer                      → recall
//   Inference sets                "**Set A.** Evidence … Which can be inferred? …" + answers box   → recall
//   ## Words you will see         table: Word | Meaning                                           → one word, match
// Match sets are made from four rows of a "Words you will see" table at a time.
// ---------------------------------------------------------------------------

export type QKind = "tf" | "mcq" | "recall" | "oneword" | "match" | "written";
export interface Question {
  id: string;
  kind: QKind;
  from: string; // which box: "self-test", "fact-trap", "mcq", "pyq-prelims", "pyq-mains", … (see FROM_LABEL)
  note: string; // note path
  heading: string; // the heading the box sits under
  sid?: string; // subtopic id ("pol4-01") when the note has one
  q: string;
  answer: string; // tf: "T" | "F"; mcq: the option letter; others: the answer text (may be "")
  why?: string; // the reason or explanation
  options?: string[]; // mcq: the option texts, a, b, c, …
  pairs?: [string, string][]; // match: [left, right] in the correct order
  marks?: number;
  year?: number;
  pyq?: boolean;
}

export const KIND_LABEL: Record<QKind, string> = {
  tf: "True or false",
  mcq: "Multiple choice",
  recall: "Recall",
  oneword: "One word",
  match: "Match the following",
  written: "Answer writing",
};
export const FROM_LABEL: Record<string, string> = {
  "self-test": "Quick self-test",
  "fact-trap": "Fact trap",
  likely: "Likely statement",
  mcq: "MCQ",
  news: "News hook",
  "pyq-prelims": "Prelims PYQ",
  "pyq-mains": "Mains PYQ",
  mains: "Mains question",
  "mains-frame": "Likely Mains question",
  model: "Model answer",
  why: "Why question",
  dimension: "Dimension wheel",
  inference: "Inference set",
  words: "Words you will see",
};

// ---- text helpers -------------------------------------------------------------------------------------------------
function hash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}
/** Markdown → plain text for a question (bold, links, wikilinks, code, confidence tags). */
export function plain(s: string): string {
  return s
    .replace(/\[\[([^\]|]*)\|([^\]]*)\]\]/g, "$2")
    .replace(/\[\[([^\]]*)\]\]/g, (_, a) => a.split("#").pop())
    .replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, "$1")
    .replace(/\[(High|Med|Medium|Low|Med-High|Low-Med)\]/gi, "")
    .replace(/\*{4,}/g, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\*)/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\\\|/g, "|")
    .replace(/\s+/g, " ")
    .trim();
}
function cells(line: string): string[] {
  const t = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return t.split(/(?<!\\)\|/).map((c) => c.trim());
}
interface Table {
  head: string[];
  rows: string[][];
}
function tableOf(lines: string[]): Table | null {
  const t = lines.filter((l) => l.trim().startsWith("|"));
  if (t.length < 3 || !/^\|?\s*:?-{2,}/.test(t[1].trim())) return null;
  return { head: cells(t[0]).map((h) => plain(h).toLowerCase()), rows: t.slice(2).map(cells) };
}
const col = (t: Table, re: RegExp) => t.head.findIndex((h) => re.test(h));
const numbered = (lines: string[]) =>
  lines.map((l) => l.match(/^\s*(\d+)[.)]\s+(.*)$/)).filter((m): m is RegExpMatchArray => !!m).map((m) => ({ n: +m[1], text: m[2] }));
const tfOf = (s: string): "T" | "F" | null => {
  const p = plain(s).toLowerCase();
  if (/^(✅|✔|true|t\b|correct|yes)/.test(p)) return "T";
  if (/^(❌|✗|✘|false|f\b|wrong|incorrect|no)/.test(p)) return "F";
  return null;
};
function marksOf(s: string): number | undefined {
  const m = s.match(/\b(\d+(?:\.\d+)?)\s*(?:m|marks?)\b/i);
  return m ? +m[1] : undefined;
}
function yearOf(s: string): number | undefined {
  const m = plain(s).match(/\b(19[5-9]\d|20[0-4]\d)\b/);
  return m ? +m[1] : undefined;
}
/** "… (a) x (b) y (c) z" → stem and options; null when there are no options. */
export function splitOptions(s: string): { stem: string; options: string[] } | null {
  const parts = s.split(/\s*\(([a-e])\)\s+/);
  if (parts.length < 5 || parts[1] !== "a") return null;
  const options: string[] = [];
  for (let i = 1; i + 1 < parts.length; i += 2) options.push(plain(parts[i + 1]).replace(/[.;,]\s*$/, ""));
  return { stem: plain(parts[0]), options };
}

// ---- the note as boxes --------------------------------------------------------------------------------------------
interface Box {
  type: string;
  title: string; // plain, without the number
  num: string; // "8.1" or ""
  lines: string[]; // the box body without "> "
  heading: string;
  sid?: string;
}
function boxesOf(text: string): { boxes: Box[]; words: { heading: string; table: Table }[] } {
  const lines = text.split("\n");
  const boxes: Box[] = [];
  const words: { heading: string; table: Table }[] = [];
  let heading = "";
  let sid: string | undefined;
  let fence = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    if (fence) continue;
    const h = l.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      heading = plain(h[2]);
      if (h[1].length <= 3) sid = undefined;
      if (/^words you will see$/i.test(heading)) {
        const body: string[] = [];
        for (let j = i + 1; j < lines.length && !/^#{1,6}\s/.test(lines[j]); j++) body.push(lines[j]);
        const t = tableOf(body);
        if (t) words.push({ heading, table: t });
      }
      continue;
    }
    const id = l.match(/ID\s+`([a-z]+\d*-\d+)`/);
    if (id) sid = id[1];
    const c = l.match(/^>\s*\[!(\w+)\][+-]?\s*(.*)$/);
    if (!c) continue;
    const body: string[] = [];
    let j = i + 1;
    for (; j < lines.length && lines[j].startsWith(">"); j++) body.push(lines[j].replace(/^>\s?/, ""));
    const t = c[2].trim();
    const num = (t.match(/^(\d+(?:\.\d+)*)\s+/) || [])[1] || "";
    boxes.push({ type: c[1].toLowerCase(), title: plain(num ? t.slice(num.length) : t), num, lines: body, heading, sid });
    i = j - 1;
  }
  return { boxes, words };
}

// ---- one parser per kind of box -----------------------------------------------------------------------------------
type Make = (q: Omit<Question, "id" | "note" | "heading" | "sid">) => void;

function selfTest(b: Box, add: Make) {
  const items = numbered(b.lines);
  const ans = b.lines.find((l) => /\*\*Answers?:?\*\*/i.test(l));
  if (!ans) return;
  const got = new Map<number, { tf: "T" | "F"; why: string }>();
  for (const part of ans.replace(/^.*?\*\*Answers?:?\*\*:?\s*/i, "").split(/\s+·\s+/)) {
    const m = part.match(/^\s*(\d+)\s*[.:)]?\s*(T|F|True|False)\b\s*(?:[—–-]\s*)?(.*)$/i);
    if (m) got.set(+m[1], { tf: m[2][0].toUpperCase() as "T" | "F", why: plain(m[3]) });
  }
  for (const it of items) {
    const a = got.get(it.n);
    if (a) add({ kind: "tf", from: "self-test", q: plain(it.text), answer: a.tf, why: a.why || undefined });
  }
}
function factTraps(b: Box, add: Make) {
  const t = tableOf(b.lines);
  if (!t) return;
  const s = col(t, /statement|claim/),
    a = col(t, /true|false|t\s*\/\s*f/),
    w = col(t, /why|reason|check|fix/);
  if (s < 0 || a < 0) return;
  for (const r of t.rows) {
    const tf = tfOf(r[a] || "");
    if (tf && r[s]) add({ kind: "tf", from: "fact-trap", q: plain(r[s]), answer: tf, why: w >= 0 && r[w] ? plain(r[w]) : undefined });
  }
}
function likely(b: Box, add: Make) {
  for (const l of b.lines) {
    const m = l.match(/\*\*Likely statement:?\*\*:?\s*(.*?)\s*→\s*(.*)$/i);
    if (!m) continue;
    const tf = tfOf(m[2]);
    const q = plain(m[1]).replace(/^["“]|["”]$/g, "");
    if (tf && q) add({ kind: "tf", from: "likely", q, answer: tf, why: plain(m[2]).replace(/^(true|false)\s*[—–-]?\s*/i, "") || undefined });
  }
}
/** Answers to an MCQ box: a table Q | Ans | Why, or lines "1 — (b) why". */
function mcqAnswers(b: Box | undefined): Map<number, { a: string; why: string }> {
  const got = new Map<number, { a: string; why: string }>();
  if (!b) return got;
  const t = tableOf(b.lines);
  if (t) {
    const q = col(t, /^(q|#|no\.?|question)$/),
      a = col(t, /^(ans|answer|key)/),
      w = col(t, /why|reason|explanation/);
    if (q >= 0 && a >= 0)
      for (const r of t.rows) {
        const letter = (plain(r[a] || "").match(/\(?([a-e])\)?/i) || [])[1];
        if (letter) got.set(+plain(r[q]), { a: letter.toLowerCase(), why: w >= 0 ? plain(r[w] || "") : "" });
      }
    return got;
  }
  for (const it of numbered(b.lines)) {
    const m = it.text.match(/^\**\(?([a-e])\)?\**\s*[—–:.-]?\s*(.*)$/i);
    if (m) got.set(it.n, { a: m[1].toLowerCase(), why: plain(m[2]) });
  }
  return got;
}
function mcqs(b: Box, all: Box[], add: Make) {
  const ref = b.title.match(/check\s+(\d+(?:\.\d+)*)/i)?.[1];
  const i = all.indexOf(b);
  const ansBox = ref ? all.find((x) => x.num === ref) : all.slice(i + 1, i + 3).find((x) => /answer/i.test(x.title));
  const ans = mcqAnswers(ansBox);
  for (const it of numbered(b.lines)) {
    const o = splitOptions(it.text);
    const a = ans.get(it.n);
    if (o && a && a.a.charCodeAt(0) - 97 < o.options.length) add({ kind: "mcq", from: "mcq", q: o.stem, options: o.options, answer: a.a, why: a.why || undefined });
  }
}
function news(b: Box, add: Make) {
  for (const it of numbered(b.lines)) {
    const s = it.text.replace(/^\*\*[^*]+:\*\*\s*/, (m) => m); // keep the label for the test below
    const ans = s.match(/\*?Answer:?\s*\(?([a-e])\)?[^*]*\*?\s*$/i);
    const body = s.replace(/^\*\*([^*]+?):?\*\*:?\s*/, "").replace(/\*?Answer:?.*$/i, "").trim();
    const o = splitOptions(body);
    if (o && ans) add({ kind: "mcq", from: "news", q: o.stem, options: o.options, answer: ans[1].toLowerCase() });
    else if (/^\*\*Mains/i.test(s)) add({ kind: "written", from: "news", q: plain(body), answer: "", marks: marksOf(s) });
  }
}
function prelimsPyq(b: Box, add: Make) {
  const t = tableOf(b.lines);
  if (!t) return;
  const y = col(t, /year/),
    q = col(t, /question/),
    a = col(t, /^answer/),
    w = col(t, /test|link|why/);
  if (q < 0 || a < 0) return;
  for (const r of t.rows) {
    if (!r[q] || !r[a]) continue;
    add({ kind: "recall", from: "pyq-prelims", q: plain(r[q]), answer: plain(r[a]), why: w >= 0 && r[w] ? `Tests: ${plain(r[w])}` : undefined, year: y >= 0 ? yearOf(r[y]) : undefined, pyq: true });
  }
}
function mainsPyq(b: Box, add: Make) {
  const t = tableOf(b.lines);
  if (!t) return;
  const y = col(t, /year/),
    q = col(t, /question/),
    m = col(t, /marks?/),
    w = col(t, /link|how|use/);
  if (q < 0) return;
  for (const r of t.rows) {
    if (!r[q] || /^not found/i.test(plain(r[q]))) continue;
    add({ kind: "written", from: "pyq-mains", q: plain(r[q]), answer: "", why: w >= 0 && r[w] ? `Links to: ${plain(r[w])}` : undefined, marks: m >= 0 ? Number(plain(r[m]).match(/[\d.]+/)?.[0]) || undefined : undefined, year: y >= 0 ? yearOf(r[y]) : undefined, pyq: true });
  }
}
function pyqBullets(b: Box, add: Make) {
  for (const l of b.lines) {
    const m = l.match(/^\s*[-*]\s+\*\*(PYQ[^*]*?|Likely question):?\*\*:?\s*(.*)$/i);
    if (!m) continue;
    const [q, frame] = m[2].split(/\s+(?:→|—)\s+/, 2);
    const isPyq = /^PYQ/i.test(m[1]);
    add({ kind: "written", from: isPyq ? "pyq-mains" : "mains-frame", q: plain(q).replace(/^["“]|["”]$/g, ""), answer: frame ? plain(frame) : "", marks: marksOf(m[1]), year: yearOf(m[1]), pyq: isPyq || undefined });
  }
}
function twisted(b: Box, add: Make) {
  for (const it of numbered(b.lines)) add({ kind: "written", from: "mains", q: plain(it.text), answer: "" });
}
function hinted(b: Box, add: Make) {
  const t = tableOf(b.lines);
  if (!t) return;
  const q = col(t, /question/),
    m = col(t, /marks?/),
    h = col(t, /hint|points|frame/);
  if (q < 0) return;
  for (const r of t.rows) {
    if (!r[q]) continue;
    const text = plain(r[q]);
    add({ kind: "written", from: /pyq/i.test(text) ? "pyq-mains" : "mains", q: text, answer: h >= 0 ? plain(r[h] || "") : "", marks: m >= 0 ? Number(plain(r[m] || "")) || undefined : undefined, year: /pyq/i.test(text) ? yearOf(text) : undefined, pyq: /pyq/i.test(text) || undefined });
  }
}
function mainsFrame(b: Box, add: Make) {
  const asks = b.lines.find((l) => /\*\*Likely asks?:?\*\*/i.test(l));
  if (!asks) return;
  const rest = b.lines.filter((l) => l !== asks && /\*\*(Frame|Keywords|Ready line|Structure|Examples?)/i.test(l)).map((l) => plain(l.replace(/^\s*[-*]\s+/, "")));
  const qs = [...asks.matchAll(/["“]([^"”]{12,})["”]/g)].map((m) => m[1]);
  for (const q of qs.length ? qs : [asks.replace(/^.*?\*\*Likely asks?:?\*\*:?\s*/i, "")]) add({ kind: "written", from: "mains-frame", q: plain(q), answer: rest.join("\n") });
}
function model(b: Box, add: Make) {
  const q = b.title.match(/["“]([^"”]{12,})["”]/)?.[1];
  if (!q) return;
  add({ kind: "written", from: "model", q: plain(q), answer: b.lines.map((l) => l.trim()).filter(Boolean).map(plain).join("\n"), marks: marksOf(b.title), year: yearOf(b.title.split(/["“]/)[0]), pyq: /pyq/i.test(b.title) || undefined });
}
function whys(b: Box, add: Make) {
  const t = tableOf(b.lines);
  if (!t || t.head.length < 2) return;
  for (const r of t.rows) {
    const q = plain(r[0] || "").replace(/^…|^\.\.\./, "").trim();
    if (q && r[1]) add({ kind: "recall", from: "why", q: /^why/i.test(q) ? q : `Why ${q}`, answer: plain(r[1]) });
  }
}
let topic = ""; // the note's title, for questions that need it ("Political: who held power?" → in which topic?)
function wheel(b: Box, add: Make) {
  const t = tableOf(b.lines);
  if (!t) return;
  const d = col(t, /dimension|lens|angle/),
    q = col(t, /question/),
    a = col(t, /answer|build/);
  if (q < 0 || a < 0) return;
  for (const r of t.rows) if (r[q] && r[a]) add({ kind: "recall", from: "dimension", q: `${topic ? topic + " · " : ""}${d >= 0 ? plain(r[d]) + ": " : ""}${plain(r[q])}`, answer: plain(r[a]) });
}
function inference(b: Box, all: Box[], add: Make) {
  const i = all.indexOf(b);
  const ansBox = all.slice(i + 1, i + 3).find((x) => /answer/i.test(x.title));
  const ans = new Map<string, string>();
  for (const l of ansBox?.lines || []) {
    const m = l.match(/^\s*[-*]\s+\*\*([A-Z])[:.]?\*\*:?\s*(.*)$/);
    if (m) ans.set(m[1], plain(m[2]));
  }
  const text = b.lines.join("\n");
  for (const m of text.matchAll(/\*\*Set ([A-Z])\.?\*\*\s*([\s\S]*?)(?=\*\*Set [A-Z]\.?\*\*|$)/g)) {
    const a = ans.get(m[1]);
    if (a) add({ kind: "recall", from: "inference", q: plain(m[2]), answer: a });
  }
}
function wordsTable(heading: string, t: Table, add: Make) {
  const rows = t.rows
    .map((r) => [plain(r[0] || ""), plain(r[1] || "")] as [string, string])
    .filter(([w, m]) => w && m && w.length <= 60 && m.length >= 8);
  for (const [w, m] of rows) add({ kind: "oneword", from: "words", q: maskTerm(m, w), answer: w });
  // match sets of four, in table order (neighbouring words are related, which makes the set harder)
  for (let i = 0; i + 4 <= rows.length; i += 4) {
    const set = rows.slice(i, i + 4).map(([w, m]) => [w, short(maskTerm(m, w))] as [string, string]);
    add({ kind: "match", from: "words", q: `Match each word with its meaning (${heading})`, answer: "", pairs: set });
  }
}
/** Hide the word itself in its meaning ("The Constitution is …" → "The ____ is …"). */
function maskTerm(meaning: string, term: string): string {
  let out = meaning;
  for (const t of termForms(term).filter((x) => x.length > 2)) out = out.replace(new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "gi"), "____");
  return out;
}
const short = (s: string) => (s.length > 110 ? s.slice(0, 107).replace(/\s+\S*$/, "") + "…" : s);
/** The forms of a term a typed answer may take: the term, without brackets, the bracket text (an abbreviation). */
export function termForms(term: string): string[] {
  const t = plain(term);
  const inBr = [...t.matchAll(/\(([^)]+)\)/g)].map((m) => m[1].trim());
  const bare = t.replace(/\s*\([^)]*\)/g, "").trim();
  const slash = bare.split(/\s*\/\s*|\s+or\s+|,\s*/).map((x) => x.trim());
  return [...new Set([t, bare, ...inBr, ...slash].filter(Boolean))];
}
const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/^(the|a|an) /, "")
    .trim();
/** Is a typed one-word answer right? Case, accents, punctuation and a leading "the" don't matter; one typo is allowed in long words. */
export function checkWord(typed: string, term: string): boolean {
  const t = norm(typed);
  if (!t) return false;
  return termForms(term).some((f) => {
    const n = norm(f);
    return n === t || (n.length >= 7 && editDistance(n, t) <= 1);
  });
}
function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 1) return 2;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

/** Every question in one note. */
export function parseQuestions(path: string, text: string): Question[] {
  const out: Question[] = [];
  const seen = new Set<string>();
  const { boxes, words } = boxesOf(text);
  topic = plain(text.match(/^#\s+(.+)$/m)?.[1] || path.split("/").pop()!.replace(/\.md$/, ""));
  let ctx: { heading: string; sid?: string } = { heading: "" };
  const add: Make = (q) => {
    if (!q.q || q.q.length < 4) return;
    const id = hash(`${path}|${q.from}|${q.q}|${q.pairs ? q.pairs.map((p) => p[0]).join() : ""}`);
    if (seen.has(id)) return;
    seen.add(id);
    out.push({ id, note: path, heading: ctx.heading, ...(ctx.sid ? { sid: ctx.sid } : {}), ...q });
  };
  for (const b of boxes) {
    ctx = b;
    const t = b.title.toLowerCase();
    if (/self-?test/.test(t)) selfTest(b, add);
    else if (/fact (and concept )?traps?/.test(t)) factTraps(b, add);
    else if (/prelims\s*[—–-]\s*what they ask/.test(t)) likely(b, add);
    else if (/\bmcqs?\b/.test(t)) mcqs(b, boxes, add);
    else if (/hook the topic to news|news hooks?/.test(t)) news(b, add);
    else if (/pyqs?\s*[—–-]\s*what they asked/.test(t)) pyqBullets(b, add);
    else if (/pyq/.test(t) && /prelims/.test(t)) prelimsPyq(b, add);
    else if (/pyq/.test(t) && /(mains|optional|paper)/.test(t)) mainsPyq(b, add);
    else if (/twisted mains/.test(t)) twisted(b, add);
    else if (/questions with (answer )?hints/.test(t)) hinted(b, add);
    else if (/mains\s*[—–-]\s*how to write/.test(t)) mainsFrame(b, add);
    else if (/model answer/.test(t)) model(b, add);
    else if (/"why" questions|why-questions|why questions/.test(t)) whys(b, add);
    else if (/dimension wheel/.test(t)) wheel(b, add);
    else if (/inference sets?/.test(t)) inference(b, boxes, add);
  }
  for (const w of words) {
    ctx = { heading: w.heading };
    wordsTable(topic, w.table, add);
  }
  return out;
}

// ---- tests: picking questions and keeping score ---------------------------------------------------------------------
export interface QResult {
  right: number;
  wrong: number;
  at: number; // last answered (ms)
  last: boolean; // the last answer was right
}
/** Fisher–Yates with a seedable random source (tests pass their own). */
export function shuffle<T>(xs: T[], rnd = Math.random): T[] {
  const a = xs.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
export type Focus = "all" | "new" | "missed";
/** A test: questions of the chosen kinds, unseen or missed ones first when asked, in random order. */
export function pickTest(qs: Question[], res: Record<string, QResult>, o: { kinds?: QKind[]; focus?: Focus; count: number; pyqOnly?: boolean }, rnd = Math.random): Question[] {
  let pool = qs.filter((q) => (!o.kinds?.length || o.kinds.includes(q.kind)) && (!o.pyqOnly || q.pyq));
  if (o.focus === "new") pool = pool.filter((q) => !res[q.id]);
  if (o.focus === "missed") pool = pool.filter((q) => res[q.id] && !res[q.id].last);
  // spread the test over notes: shuffle, then take round-robin by note so one long note does not fill it
  const byNote = new Map<string, Question[]>();
  for (const q of shuffle(pool, rnd)) (byNote.get(q.note) || byNote.set(q.note, []).get(q.note)!).push(q);
  const lists = shuffle([...byNote.values()], rnd);
  const out: Question[] = [];
  for (let k = 0; out.length < o.count && lists.some((l) => l.length > k); k++) for (const l of lists) if (l[k] && out.length < o.count) out.push(l[k]);
  return out;
}
export function record(res: Record<string, QResult>, id: string, right: boolean, now = Date.now()): QResult {
  const r = res[id] || { right: 0, wrong: 0, at: 0, last: false };
  const n = { right: r.right + (right ? 1 : 0), wrong: r.wrong + (right ? 0 : 1), at: now, last: right };
  res[id] = n;
  return n;
}
/** A suggested time for an answer: about 7 minutes for 10 marks, 11 for 15, 18 for 20 (UPSC pace). */
export const writeMinutes = (marks?: number) => (marks ? Math.max(3, Math.round(marks * 0.75)) : 7);
