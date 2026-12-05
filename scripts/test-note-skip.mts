// Tests for src/noteSkip.ts on the real vault: every callout title and heading is classified, the known box titles
// land in the right kind, and nothing core (📘 The essentials, 🔖 ID lines' headings) is ever skipped.
// Run: node --experimental-strip-types scripts/test-note-skip.mts [vault]
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { calloutKind, headingKind, clean } from "../src/noteSkip.ts";

setTimeout(() => (console.error("TIMEOUT"), process.exit(2)), 30_000).unref();
const vault = process.argv[2] || `${process.env.HOME}/vscode-workspace/whatnext`;
let fails = 0;
const ok = (c: boolean, m: string) => void (!c && (fails++, console.log("FAIL", m)));

// known titles → kind
const CASES: [string, string, string | null][] = [
  ["📘 The essentials", "abstract", null],
  ["🔍 Beyond the book", "info", "beyond"],
  ["📚 More details — further reading (not in the audio)", "note", "more"],
  ["🔗 Then → now", "success", "thennow"],
  ["✍️ Mains — how to write it", "tip", "mains"],
  ["🎯 Prelims — what they ask", "question", "prelims"],
  ["🧾 In short", "summary", "inshort"],
  ["✅ Quick self-test", "check", "qa"],
  ["🎯 PYQs on this subtopic", "question", "qa"],
  ["8.2 Answers with reasons", "success", "answers"],
  ["Model answer (250 words)", "example", "answers"],
  ["How Chapter 4 is laid out (exam-focus format, rewritten 1 Dec 2026)", "abstract", "overview"],
  ["15.1 Where to look (free)", "note", "sources"],
  ["Resource map — what to read for this topic", "abstract", "sources"],
  ["⚖️ Landmark cases", "abstract", null],
  ["Theories at a glance (for the 15-type question)", "abstract", null],
  ["Sources table — traveller · came from · ruler at the time", "note", null],
  ["Trap", "warning", null],
  ["Mnemonics", "tip", null],
];
for (const [t, ty, want] of CASES) ok(calloutKind(t, ty) === want, `callout "${t}" → ${calloutKind(t, ty)}, want ${want}`);
const HEADS: [string, string | null, boolean][] = [
  ["Contents", "overview", false],
  ["0. Mind map of this note", "overview", false],
  ["Chapter 4 at a glance", "overview", false],
  ["Article map", "overview", false],
  ["1. Sources and links", "sources", false],
  ["2. Previous-year questions (PYQs)", "qa", false],
  ["7. Mains practice questions (easy to hard)", "qa", false],
  ["14.3 Flashcards", "qa", false],
  ["Chapter 4 — Salient Features of the Constitution (Laxmikanth Ch 4)", null, true],
  ["Part I — The Constitution as a document", null, true],
  ["A6. Blend of rigidity and flexibility — three ways to amend", null, false],
  ["9. A6 · Blend of rigidity and flexibility — three ways to amend", null, false],
  ["24. A21 · Topic wrap-up — the features at a glance", null, false],
  ["Part II — Right to Equality, Articles 14 to 18", null, true],
  ["Chapter 4 exam kit — Mains answer frames and Prelims traps", null, false],
  ["4. The core content — salient and borrowed features", null, false],
  ["10. One-page revision sheet", null, false],
];
for (const [t, want, lead] of HEADS) {
  const h = headingKind(t);
  ok(h.kind === want && h.lead === lead, `heading "${t}" → ${JSON.stringify(h)}, want ${want}/${lead}`);
}
ok(clean("14.3 Flashcards") === "flashcards", "clean strips numbering");

// the whole vault: tally kinds, and make sure no subtopic heading (one with a 🔖 ID line under it) is skipped
const files = execFileSync("git", ["-C", vault, "ls-files", "*.md"], { encoding: "utf8" }).trim().split("\n");
const tally: Record<string, number> = {};
let boxes = 0, heads = 0;
for (const f of files) {
  const lines = readFileSync(`${vault}/${f}`, "utf8").split("\n");
  lines.forEach((l, i) => {
    const c = /^(?:> ?)+\[!(\w+)\][+-]?\s*(.*)$/.exec(l);
    if (c) {
      boxes++;
      const k = calloutKind(c[2], c[1]) || "—";
      tally[`box ${k}`] = (tally[`box ${k}`] || 0) + 1;
      if (/📘 The essentials/.test(c[2])) ok(k === "—", `${f}:${i + 1} essentials skipped as ${k}`);
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(l);
    if (h && !lines.slice(i + 1, i + 4).some((x) => x.startsWith("```"))) {
      heads++;
      const k = headingKind(h[2]).kind || "—";
      tally[`heading ${k}`] = (tally[`heading ${k}`] || 0) + 1;
      if (lines.slice(i + 1, i + 3).some((x) => x.startsWith("🔖"))) ok(k === "—", `${f}:${i + 1} subtopic heading skipped as ${k}: ${h[2]}`);
    }
  });
}
console.log(`${files.length} notes · ${boxes} boxes · ${heads} headings`);
console.log(Object.entries(tally).sort().map(([k, v]) => `  ${k}: ${v}`).join("\n"));
console.log(fails ? `${fails} FAILED` : "all passed");
process.exit(fails ? 1 : 0);
