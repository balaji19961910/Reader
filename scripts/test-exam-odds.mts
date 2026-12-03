// Exam odds (src/examOdds.ts): the notes' 📈 lines are read right, rolled up, and joined with test results.
//   npx tsx scripts/test-exam-odds.mts [vault]
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { knownOf, level, parseOdds, priority, rollUp, roundEven } from "../src/examOdds.ts";

setTimeout(() => (console.log("TIMEOUT"), process.exit(2)), 60_000).unref();
const vault = process.argv[2] || `${process.env.HOME}/vscode-workspace/whatnext`;
let bad = 0;
const ok = (c: boolean, m: string) => (c ? console.log("ok  ", m) : (bad++, console.log("BAD ", m)));

// a small made-up note
const t = `# T\n\n📈 **Topic odds** (x): PYQ cycle **90** · Prelims↔Mains **20** · current affairs **80** · **overall 70** · _P 3 years_\n\n### A1. First part\n\n🔖 **ID \`abct1-01\`** · x\n\n📈 **Exam odds** (0–100, higher = more likely; [[x|how]]): PYQ cycle **24** · Prelims↔Mains **10** · current affairs **43** · **overall 27** · _from Prelims 2003 · 3 dated news items_\n\n### A2. Second\n\n🔖 **ID \`abct1-02\`** · x\n\n📈 **Exam odds** (…): PYQ cycle **5** · Prelims↔Mains **0** · current affairs **10** · **overall 5** · _from no PYQ yet_\n`;
const c = parseOdds("UPSC/X/T.md", "T", t)!;
ok(c.units.length === 2 && c.units[0].sid === "abct1-01" && c.units[1].sid === "abct1-02", "two subtopics with their IDs");
ok(c.units[0].heading === "A1. First part" && c.units[0].odds.o === 27 && c.units[0].odds.from === "from Prelims 2003 · 3 dated news items", "numbers, heading and evidence");
ok(c.odds.o === 70 && c.odds.c === 90, "the Topic odds line is the chapter's number");
ok(parseOdds("a.md", "a", "# a\nno odds") === null, "a note without odds gives nothing");
const one = parseOdds("u.md", "U", "# U\n📈 **Exam odds** (x): PYQ cycle **50** · Prelims↔Mains **40** · current affairs **30** · **overall 41**")!;
ok(one.units.length === 1 && one.units[0].sid === "" && one.odds.o === Math.round(41 / 2 + 41 / 2), "a note that is one unit rolls up from itself");
ok(roundEven(88.5) === 88 && roundEven(89.5) === 90 && roundEven(88.4) === 88, "rounds a half to even, as Python does");
ok(rollUp([{ c: 100, pm: 0, ca: 50, o: 80 }, { c: 0, pm: 0, ca: 50, o: 40 }]).o === 70, "roll up = ½ highest + ½ average");
const k = knownOf(["a", "b", "c", "d"], { a: { last: true }, b: { last: false } });
ok(k.answered === 2 && k.right === 1 && k.known === 0.25, "known = right last time over all its questions");
ok(priority(80, 0.25) === 60 && priority(80, 1) === 0, "priority = odds × (1 − known)");
ok(level(70) === "High" && level(40) === "Medium" && level(39) === "Low", "levels 70+ / 40–69 / under 40");

// the real vault: every UPSC note with 📈 lines parses, and the subtopic count matches the lines
const files: string[] = [];
const walk = (d: string) => {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (f.endsWith(".md")) files.push(p);
  }
};
walk(join(vault, "UPSC"));
let lines = 0;
let units = 0;
let chapters = 0;
for (const f of files) {
  const text = readFileSync(f, "utf8");
  lines += (text.match(/^📈 \*\*Exam odds\*\*/gm) || []).length;
  const r = parseOdds(f, f, text);
  if (r) (chapters++, (units += r.units.length));
}
ok(units === lines && lines > 0, `vault: ${lines} subtopic lines, ${units} read, in ${chapters} notes`);
const fr = parseOdds("fr", "FR", readFileSync(join(vault, "UPSC/Polity/Fundamental Rights.md"), "utf8"));
ok(!!fr && fr.units.length === 33 && fr.units.every((u) => /^polt4-\d\d$/.test(u.sid)), "Fundamental Rights: 33 subtopics, each with its polt4 ID");
console.log(`${bad} failures`);
process.exit(bad ? 1 : 0);
