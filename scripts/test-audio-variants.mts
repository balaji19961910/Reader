// Tests for src/audioVariants.ts on the vault's real media index.
// Run: node scripts/test-audio-variants.mts [path to .reader/media.json]
import { readFileSync } from "node:fs";
import { alternatives, choose, mapPosition, matchPart, typeOf, variantOf, kindsOf } from "../src/audioVariants.ts";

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
console.log(`${switches} switches checked, ${byPart} matched by subtopic id, ${fails} failures`);
process.exit(fails ? 1 : 0);
