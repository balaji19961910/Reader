// Read every note of the vault, extract its questions (src/questions.ts), check them, and write .reader/questions.json.
// Run: node scripts/extract-questions.mts [vault path] [--write]
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { checkWord, parseQuestions, pickTest, record, type Question, type QResult } from "../src/questions.ts";

setTimeout(() => (console.error("TIMEOUT"), process.exit(2)), 60_000).unref();
const vault = process.argv.find((a, i) => i > 1 && !a.startsWith("--")) || `${process.env.HOME}/vscode-workspace/whatnext`;
const files = execFileSync("git", ["-C", vault, "ls-files", "*.md"], { encoding: "utf8" })
  .split("\n")
  .filter((p) => p && !p.split("/").some((d) => d.startsWith(".")) && !/SKILL\.md$|^tools\//.test(p));
let fails = 0;
const bad = (m: string) => (fails++, fails <= 25 && console.log("BAD", m));
const all: Question[] = [];
for (const f of files) all.push(...parseQuestions(f, readFileSync(`${vault}/${f}`, "utf8")));

const ids = new Set<string>();
for (const q of all) {
  if (ids.has(q.id)) bad(`duplicate id ${q.id} ${q.note}`);
  ids.add(q.id);
  if (q.kind === "tf" && !/^[TF]$/.test(q.answer)) bad(`tf answer ${q.note}: ${q.q}`);
  if (q.kind === "mcq" && (!q.options || q.options.length < 2 || q.answer.charCodeAt(0) - 97 >= q.options.length)) bad(`mcq ${q.note}: ${q.q}`);
  if (q.kind === "match" && (!q.pairs || q.pairs.length !== 4)) bad(`match ${q.note}`);
  if (q.kind === "recall" && !q.answer) bad(`recall without answer ${q.note}: ${q.q}`);
  if (/\*\*|\[\[|\]\(/.test(q.q + (q.options || []).join())) bad(`markdown left ${q.note}: ${q.q.slice(0, 80)}`);
  if (q.q.length > 1500) bad(`very long ${q.note}: ${q.q.slice(0, 60)}`);
}
// one-word checking
const ok = (c: boolean, m: string) => !c && bad(m);
ok(checkWord("east india company", "**East India Company (EIC)**"), "word: no brackets");
ok(checkWord("EIC", "East India Company (EIC)"), "word: abbreviation");
ok(checkWord("Constitusion", "Constitution"), "word: one typo in a long word");
ok(!checkWord("Charta", "Charter"), "word: a different word");
ok(!checkWord("", "Charter"), "word: empty");
// picking tests
const res: Record<string, QResult> = {};
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const t1 = pickTest(all, res, { count: 20 }, rnd);
ok(t1.length === 20 && new Set(t1.map((q) => q.id)).size === 20, "test of 20, no repeats");
ok(new Set(t1.map((q) => q.note)).size >= 10, "a test spreads over notes");
for (const q of t1.slice(0, 5)) record(res, q.id, false);
for (const q of t1.slice(5)) record(res, q.id, true);
const missed = pickTest(all, res, { count: 50, focus: "missed" }, rnd);
ok(missed.length === 5 && missed.every((q) => t1.slice(0, 5).includes(q)), "missed only");
ok(pickTest(all, res, { count: all.length, focus: "new" }, rnd).length === all.length - 20, "new only");
ok(pickTest(all, res, { count: 30, kinds: ["mcq"] }, rnd).every((q) => q.kind === "mcq"), "kind filter");
ok(pickTest(all, res, { count: 30, pyqOnly: true }, rnd).every((q) => q.pyq), "PYQ filter");

const count = (k: (q: Question) => string) => Object.entries(all.reduce((m, q) => ((m[k(q)] = (m[k(q)] || 0) + 1), m), {} as Record<string, number>)).sort((a, b) => b[1] - a[1]);
console.log(`${all.length} questions from ${new Set(all.map((q) => q.note)).size} of ${files.length} notes`);
console.log("by kind:", count((q) => q.kind).map(([k, n]) => `${k} ${n}`).join(", "));
console.log("by box:", count((q) => q.from).map(([k, n]) => `${k} ${n}`).join(", "));
console.log("PYQs:", all.filter((q) => q.pyq).length, "· by area:", count((q) => q.note.split("/")[0]).map(([k, n]) => `${k} ${n}`).join(", "));
if (process.argv.includes("--sample")) for (const k of ["tf", "mcq", "recall", "oneword", "match", "written"]) console.log(JSON.stringify(all.filter((q) => q.kind === k)[3], null, 1).slice(0, 900));
if (process.argv.includes("--write")) {
  const out = { _about: "Questions read from the notes by Reader (src/questions.ts). Built by scripts/extract-questions.mts; do not edit.", built: new Date().toISOString().slice(0, 10), count: all.length, questions: all };
  writeFileSync(`${vault}/.reader/questions.json`, JSON.stringify(out, null, 1) + "\n");
  console.log("wrote .reader/questions.json");
}
console.log(`${fails} failures`);
process.exit(fails ? 1 : 0);
