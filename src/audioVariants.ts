// ---------------------------------------------------------------------------
// Voices and versions of one chapter's audio (pure: no DOM, tested in scripts/test-audio-variants.mts).
//
// A chapter has many tracks. Each track is
//   * a kind of listening ("audiobook", "spoken", "exam focus", "reversed", "revision"),
//   * read by a voice ("Ava", "Puck", …),
//   * in a version: the track's `version` ("v1", "v2") and/or the note in brackets after the kind
//     ("normal speed", "old names"). No version = "Standard".
// Tracks of the same kind share their parts (marks with subtopic ids such as "pol1-07"), so the player can
// move from one voice or version to another and carry on at the same part.
// ---------------------------------------------------------------------------

export interface VMark {
  t: number;
  title: string;
  id?: string;
}
export interface VTrack {
  id: string;
  voice: string;
  version: string | null;
  kind: string;
  duration: number;
  marks: VMark[];
  sid?: string; // a per-subtopic file: the subtopic it holds ("pol1-07"); its set is the chapter's files of one kind, voice and version
}
export interface Choice {
  kind?: string; // listening kind (typeOf)
  voice?: string;
  variant?: string; // variantOf ("" = Standard)
}

/** "audiobook (normal speed)" → "audiobook". */
export const typeOf = (t: { kind: string }) => t.kind.replace(/\s*\([^)]*\)\s*$/, "").trim() || t.kind;
/** "v2", "normal speed", "v1 · old names" or "" (Standard). */
export function variantOf(t: { kind: string; version: string | null }): string {
  const note = (t.kind.match(/\(([^)]*)\)\s*$/) || [])[1] || "";
  return [t.version || "", note.trim()].filter(Boolean).join(" · ");
}
export const variantLabel = (v: string) => v || "Standard";

const uniq = <T,>(xs: T[]) => [...new Set(xs)];

/** The kinds of listening a chapter has, best first (tracks arrive best-first). */
export const kindsOf = (tracks: VTrack[]) => uniq(tracks.map(typeOf));

// ---- per-subtopic files ---------------------------------------------------------------------------------------
/** Files of one kind, voice and version form a set (one file, or one file per subtopic). */
export const setKey = (t: VTrack) => `${typeOf(t)}|${t.voice}|${variantOf(t)}`;
const sidNum = (t: VTrack) => Number((t.sid || "").split("-").pop()) || 0;
/** The files of `t`'s set in listening order (subtopic order for per-subtopic files). */
export function setOf<T extends VTrack>(tracks: T[], t: T): T[] {
  if (!t.sid) return [t];
  return tracks.filter((x) => x.sid && setKey(x) === setKey(t)).sort((a, b) => sidNum(a) - sidNum(b));
}
/** The next (dir 1) or previous (dir -1) file of a per-subtopic set, or null. */
export function neighbour<T extends VTrack>(tracks: T[], t: T, dir: 1 | -1): T | null {
  const s = setOf(tracks, t);
  const i = s.findIndex((x) => x.id === t.id);
  return i >= 0 ? s[i + dir] || null : null;
}
const holds = (t: VTrack, partId?: string) => !!partId && (t.sid === partId || t.marks.some((m) => m.id === partId));
/** Of several candidate files, the one that holds `partId` (else the first). */
const pickIn = <T extends VTrack>(c: T[], partId?: string): T => c.find((t) => holds(t, partId)) || c[0];

/**
 * The track to play for a chapter: the chapter's own choice first, then the preferred voice, then the best track.
 * Each part of the choice is kept when it can be (a voice without that version still gets that voice).
 */
export function choose<T extends VTrack>(tracks: T[], preferredVoice: string, c: Choice = {}): T | null {
  if (!tracks.length) return null;
  const kind = c.kind && tracks.some((t) => typeOf(t) === c.kind) ? c.kind : typeOf(tracks.find((t) => t.voice === preferredVoice) || tracks[0]);
  const ofKind = tracks.filter((t) => typeOf(t) === kind);
  const voice = [c.voice, preferredVoice].find((v) => v && ofKind.some((t) => t.voice === v)) || ofKind[0].voice;
  const ofVoice = ofKind.filter((t) => t.voice === voice);
  const variant = c.variant !== undefined && ofVoice.some((t) => variantOf(t) === c.variant) ? c.variant : variantOf(ofVoice[0]);
  return setOf(tracks, ofVoice.find((t) => variantOf(t) === variant)!)[0]; // per-subtopic sets start at their first subtopic
}
export const choiceOf = (t: VTrack): Choice => ({ kind: typeOf(t), voice: t.voice, variant: variantOf(t) });

/** What the player can switch to from `cur`: other voices (same kind), other versions (same kind and voice), other kinds. */
export function alternatives<T extends VTrack>(tracks: T[], cur: T, partId?: string) {
  const kind = typeOf(cur);
  const ofKind = tracks.filter((t) => typeOf(t) === kind);
  const variant = variantOf(cur);
  const voices = uniq(ofKind.map((t) => t.voice)).map((voice) => {
    const mine = ofKind.filter((t) => t.voice === voice);
    const same = mine.filter((t) => variantOf(t) === variant);
    return { voice, track: pickIn(same.length ? same : mine, partId) };
  });
  const mineV = ofKind.filter((t) => t.voice === cur.voice);
  const versions = uniq(mineV.map(variantOf)).map((v) => {
    const c = mineV.filter((t) => variantOf(t) === v);
    return { variant: v, track: c.some((t) => t.id === cur.id) ? cur : pickIn(c, partId) };
  });
  const kinds = kindsOf(tracks).map((k) => {
    const first = choose(tracks, cur.voice, { kind: k, voice: cur.voice, variant }) as T;
    return { kind: k, track: k === kind ? cur : pickIn(setOf(tracks, first), partId) };
  });
  return { voices, versions, kinds };
}

export function markAt(t: VTrack, pos: number): number {
  let i = -1;
  for (let k = 0; k < t.marks.length; k++) if (t.marks[k].t <= pos + 0.5) i = k;
  return i;
}
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const partEnd = (t: VTrack, i: number) => (i + 1 < t.marks.length ? t.marks[i + 1].t : t.duration);

/** The part of `to` that matches part `i` of `from`: same subtopic id, else same title, else -1. */
export function matchPart(from: VTrack, i: number, to: VTrack): number {
  const m = from.marks[i];
  if (!m) return -1;
  if (m.id) {
    const j = to.marks.findIndex((x) => x.id === m.id);
    if (j >= 0) return j;
  }
  const n = norm(m.title);
  return to.marks.findIndex((x) => norm(x.title) === n);
}

/**
 * Where to continue in `to` when the listener is at `pos` in `from`.
 *   part  — the same part, at the same share of it (other voices read at other speeds), a little before so a
 *           sentence is not cut;
 *   share — same kind, no matching part: the same share of the whole track;
 *   start — another kind with no matching part: from the start.
 */
export function mapPosition(from: VTrack, pos: number, to: VTrack): { t: number; how: "part" | "share" | "start"; part?: string } {
  const i = markAt(from, pos);
  const j = i >= 0 ? matchPart(from, i, to) : -1;
  if (j >= 0) {
    const a = from.marks[i].t;
    const share = Math.min(1, Math.max(0, (pos - a) / Math.max(1, partEnd(from, i) - a)));
    const b = to.marks[j].t;
    const t = b + share * (partEnd(to, j) - b);
    return { t: share < 0.03 ? b : Math.max(b, t - 3), how: "part", part: to.marks[j].title };
  }
  if (typeOf(from) === typeOf(to) && from.duration > 0) return { t: Math.max(0, (pos / from.duration) * to.duration - 3), how: "share" };
  return { t: 0, how: "start" };
}
