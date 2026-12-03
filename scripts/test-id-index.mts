// Tests for src/idIndex.ts on the vault's real notes. Run: node scripts/test-id-index.mts [vault]
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { buildIdIndex, findIds, parseIdQuery } from "../src/idIndex.ts";

setTimeout(() => (console.error("TIMEOUT"), process.exit(2)), 20_000).unref();
const vault = process.argv[2] || `${process.env.HOME}/vscode-workspace/whatnext`;
let fails = 0;
const ok = (c: boolean, m: string) => void (!c && (fails++, console.log("FAIL", m)));

const files = execFileSync("git", ["-C", vault, "ls-files", "*.md"], { encoding: "utf8" }).trim().split("\n");
const notes = files.filter((p) => !p.split("/").some((d) => d.startsWith("."))).map((p) => ({ path: p, title: p.split("/").pop()!.replace(/\.md$/, ""), text: readFileSync(`${vault}/${p}`, "utf8") }));
const t0 = Date.now();
const ix = buildIdIndex(notes);
const ms = Date.now() - t0;

// every 🔖 ID in the vault is in the index, once, and points to the note that defines it
const defined = new Set<string>();
for (const n of notes) for (const m of n.text.matchAll(/^\s*(?:>\s*)*🔖\s*\*\*ID\s*`([a-z]+\d+-\d+)`/gm)) defined.add(m[1]);
ok(defined.size > 200, `found ${defined.size} subtopic IDs`);
for (const id of defined) ok(ix.byId.has(id), `indexed ${id}`);
ok(ix.list.length === ix.byId.size, "no duplicates");

const e = ix.byId.get("pol4-02")!;
ok(!!e && e.path.endsWith("Salient and Borrowed Features of the Constitution.md") && /Lengthiest written constitution/.test(e.title), `pol4-02 → ${e?.title}`);
ok(ix.byId.get("ant1-03")?.title.includes("Holism") === true, "ant1-03 → Holism");
ok(ix.byId.get("c05")?.kind === "topic" && ix.byId.get("p11")?.kind === "topic", "FAANG topic IDs c05, p11");

// earlier IDs (chapters became syllabus topics, 3 Dec 2026): the old ID finds the same subtopic as the new one
const nw = ix.byId.get("polt3-02"), old = ix.byId.get("pol4-02");
ok(!!nw && !!old && nw.path === old.path && nw.title === old.title && old.alias === "polt3-02", "pol4-02 is an earlier name of polt3-02");
const moved = ix.byId.get("ant1-19");
ok(!!moved && moved.path.endsWith("Anthropology and Other Disciplines.md") && moved.alias === "antt2-02", `ant1-19 moved to unit 1.2 → ${moved?.path}`);
ok(findIds(ix, "polt3").length === 25 && findIds(ix, "pol4").length === 24, "a topic lists its 25 subtopics, its earlier chapter the 24 that had earlier IDs (A25 was added later)");
ok(findIds(ix, "pol").filter((x) => x.title === nw?.title).length === 1, "a subject query lists a subtopic once, not under both IDs");
ok(findIds(ix, "polt3 2")[0]?.id === "polt3-02", "loose typing of a topic ID");

// the loose ways to type an ID
for (const q of ["pol4-02", "POL4-02", "pol4 2", "pol4-2", " Pol4 - 02 ", "pol4.02"]) ok(findIds(ix, q)[0]?.id === "pol4-02", `"${q}" → pol4-02`);
for (const q of ["C05", "c5", "c-5"]) ok(findIds(ix, q)[0]?.id === "c05", `"${q}" → c05`);
const ch = findIds(ix, "pol4");
ok(ch.length >= 20 && ch.every((x) => x.id.startsWith("pol4-")) && ch[0].id === "pol4-01", `pol4 lists its subtopics (${ch.length})`);
const subj = findIds(ix, "POL");
ok(subj.length > ch.length && subj.every((x) => x.id.startsWith("pol")), `pol lists every Polity ID (${subj.length})`);
const suf = findIds(ix, "pol-07");
ok(suf.length >= 2 && suf.every((x) => /^pol\d+-07$/.test(x.id)), `pol-07 → subtopic 7 of each Polity chapter (${suf.map((x) => x.id)})`);
ok(["holism", "federal system", "article 370", "constitution"].every((w) => findIds(ix, w).length === 0), "words find no IDs");
ok(findIds(ix, "pol9-99").length === 0, "unknown ID → nothing");

console.log(`${ix.byId.size} IDs from ${notes.length} notes in ${ms} ms, ${fails} failures`);
process.exit(fails ? 1 : 0);
