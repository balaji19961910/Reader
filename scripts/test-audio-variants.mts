// Tests for src/audioVariants.ts on the vault's real media index.
// Run: node scripts/test-audio-variants.mts [path to .reader/media.json]
import { readFileSync } from "node:fs";
import { alternatives, choose, mapPosition, matchPart, neighbour, setOf, typeOf, variantOf, kindsOf } from "../src/audioVariants.ts";

setTimeout(() => (console.error("TIMEOUT"), process.exit(2)), 20_000).unref();
const path = process.argv[2] || `${process.env.HOME}/vscode-workspace/whatnext/.reader/media.json`;
const lib = JSON.parse(readFileSync(path, "utf8"));
let fails = 0;
const ok = (c: boolean, msg: string) => {
  if (!c) (fails++, console.log("FAIL", msg));
};

ok(typeOf({ kind: "audiobook (normal speed)" }) === "audiobook", "typeOf strips brackets");
ok(variantOf({ kind: "spoken", version: "v2" }) === "v2", "variant from version");
ok(variantOf({ kind: "reversed (old names)", version: null }) === "old names", "variant from brackets");
ok(variantOf({ kind: "audiobook", version: null }) === "", "standard");

let switches = 0, byPart = 0;
for (const c of lib.chapters) {
  const tracks = c.tracks;
  if (!tracks.length) continue;
  // choose keeps each part of the choice
  for (const t of tracks) {
    const got = choose(tracks, "Ava", { kind: typeOf(t), voice: t.voice, variant: variantOf(t) });
    ok(got === t || (got!.voice === t.voice && typeOf(got!) === typeOf(t) && variantOf(got!) === variantOf(t)), `choose round-trip ${c.key} ${t.name}`);
  }
  ok(choose(tracks, "Nobody")!.id === tracks[0].id, `fallback to best ${c.key}`);
  const cur = choose(tracks, "Ava")!;
  const alt = alternatives(tracks, cur);
  ok(alt.voices.some((v) => v.voice === cur.voice), `current voice listed ${c.key}`);
  ok(alt.versions.every((v) => v.track.voice === cur.voice && typeOf(v.track) === typeOf(cur)), `versions same voice+kind ${c.key}`);
  ok(alt.kinds.length === kindsOf(tracks).length, `kinds ${c.key}`);
  // every switch from the middle of every part lands inside the same part when ids exist
  for (const from of tracks)
    for (const { track: to } of alternatives(tracks, from).voices.concat(alternatives(tracks, from).versions)) {
      from.marks.forEach((m: any, i: number) => {
        const end = i + 1 < from.marks.length ? from.marks[i + 1].t : from.duration;
        const pos = m.t + 0.5 * (end - m.t);
        const r = mapPosition(from, pos, to);
        switches++;
        ok(r.t >= 0 && r.t <= to.duration, `in range ${from.name} → ${to.name}`);
        if (m.id && to.marks.some((x: any) => x.id === m.id)) {
          byPart++;
          const j = matchPart(from, i, to);
          const jEnd = j + 1 < to.marks.length ? to.marks[j + 1].t : to.duration;
          ok(r.how === "part" && to.marks[j].id === m.id && r.t >= to.marks[j].t && r.t < jEnd, `same part ${m.id} ${from.name} → ${to.name} at ${r.t}`);
        }
      });
    }
}
// start of a part maps to the start of the same part
const pol2 = lib.chapters.find((c: any) => c.idPrefix === "pol2");
if (pol2) {
  const a = pol2.tracks.find((t: any) => t.voice === "Puck" && t.version === "v1");
  const b = pol2.tracks.find((t: any) => t.voice === "Ava" && t.version === "v2");
  const m = a.marks.find((x: any) => x.id);
  const r = mapPosition(a, m.t, b);
  ok(r.how === "part" && r.t === b.marks.find((x: any) => x.id === m.id).t, "part start → part start");
  console.log(`pol2 example: Puck v1 at ${m.t}s (${m.id}) → Ava v2 at ${r.t}s`);
}
// ---- per-subtopic files (one file per subtopic, a set per kind+voice+version) ----
{
  const full = (voice: string) => ({ id: `full-${voice}`, voice, version: null, kind: "spoken", duration: 300,
    marks: [{ t: 0, title: "Intro" }, { t: 60, title: "1 — A", id: "pol9-01" }, { t: 140, title: "2 — B", id: "pol9-02" }, { t: 220, title: "3 — C", id: "pol9-03" }] });
  const part = (voice: string, n: number, dur: number) => ({ id: `p-${voice}-${n}`, voice, version: null, kind: "spoken", duration: dur, sid: `pol9-0${n}`,
    marks: [{ t: 0, title: `${n} — X`, id: `pol9-0${n}` }] });
  // per-subtopic sets in another version ("parts" in brackets keeps them apart from the full track's set)
  const P = (voice: string, n: number, d: number) => ({ ...part(voice, n, d), kind: "spoken (parts)" });
  const tracks: any[] = [full("Ava"), full("Puck"), P("Ava", 2, 90), P("Ava", 1, 80), P("Ava", 3, 70), P("Puck", 1, 60), P("Puck", 3, 50), P("Puck", 2, 40)];
  const avaSet = setOf(tracks, tracks[2]);
  ok(avaSet.map((t) => t.sid).join() === "pol9-01,pol9-02,pol9-03", "set in subtopic order");
  ok(neighbour(tracks, avaSet[0], 1)?.sid === "pol9-02" && neighbour(tracks, avaSet[2], 1) === null && neighbour(tracks, avaSet[0], -1) === null, "next / previous file");
  ok(choose(tracks, "Ava", { kind: "spoken", voice: "Ava", variant: "parts" })?.id === "p-Ava-1", "a per-subtopic set starts at its first subtopic");
  const a2 = tracks.find((t) => t.id === "p-Ava-2");
  const alt = alternatives(tracks, a2, "pol9-02");
  ok(alt.voices.find((v) => v.voice === "Puck")!.track.id === "p-Puck-2", "voice switch lands in the file of the same subtopic");
  ok(alt.versions.length === 2 && alt.versions.find((v) => v.variant === "")!.track.id === "full-Ava", "versions: one chip per version, not per file");
  const r = mapPosition(a2, 45, alt.voices.find((v) => v.voice === "Puck")!.track);
  ok(r.how === "part" && r.t >= 0 && r.t <= 40, `half-way through a subtopic file → same share of the other voice's file (${r.t})`);
  const fromFull = alternatives(tracks, tracks[0], "pol9-03").versions.find((v) => v.variant === "parts")!.track;
  ok(fromFull.id === "p-Ava-3", "full track at subtopic 3 → the parts version's file for subtopic 3");
  const m = mapPosition(tracks[0], 260, fromFull);
  ok(m.how === "part" && Math.abs(m.t - 0.5 * 70 + 3) < 1.5, `position carried into the subtopic file (${m.t})`);
  console.log("per-subtopic sets: checked");
}
console.log(`${switches} switches checked, ${byPart} matched by subtopic id, ${fails} failures`);
process.exit(fails ? 1 : 0);
