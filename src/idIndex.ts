// ---------------------------------------------------------------------------
// Index of the IDs in the notes, for search by ID (pure: no DOM, tested in scripts/test-id-index.mts).
//
//   * Subtopic IDs: the "🔖 **ID `pol4-02`** · …" line under each subtopic heading of a chapter note.
//   * Topic IDs: FAANG track notes whose title starts with a letter and two digits ("# C05 · Containers…").
//
// A query is read loosely: "POL4-02", "pol4 2", "pol4-2" are the same ID; "pol4" lists the chapter's
// subtopics; "pol" lists every Polity ID; "pol-07" lists subtopic 7 of every Polity chapter; "c5" is C05.
// ---------------------------------------------------------------------------

export interface IdEntry {
  id: string; // "pol4-02" or "c05"
  path: string; // the note
  title: string; // the subtopic heading ("A2. Lengthiest written constitution …") or the note title
  note: string; // the note's title
  kind: "subtopic" | "topic";
}
export interface IdIndex {
  byId: Map<string, IdEntry>;
  list: IdEntry[]; // in note order
}

// a definition line starts with the bookmark and the bold ID; a line that only mentions an ID (docs, examples) does not
const SUB_RE = /^\s*(?:>\s*)*🔖\s*\*\*ID\s*`([a-z]+\d+-\d+)`/;
const TOPIC_RE = /^#\s+([A-Z])(\d{2})\b/m;

export function buildIdIndex(notes: { path: string; title: string; text: string }[]): IdIndex {
  const byId = new Map<string, IdEntry>();
  const list: IdEntry[] = [];
  const add = (e: IdEntry) => {
    if (byId.has(e.id)) return; // the first place an ID is defined wins (later lines only mention it)
    byId.set(e.id, e);
    list.push(e);
  };
  for (const n of notes) {
    const t = n.text.match(TOPIC_RE);
    if (t) add({ id: (t[1] + t[2]).toLowerCase(), path: n.path, title: n.title, note: n.title, kind: "topic" });
    if (!n.text.includes("🔖")) continue;
    let heading = "";
    for (const line of n.text.split("\n")) {
      const h = line.match(/^#{1,6}\s+(.+?)\s*#*\s*$/);
      if (h) {
        heading = h[1].replace(/[*_`]/g, "");
        continue;
      }
      const m = line.match(SUB_RE);
      if (m) add({ id: m[1], path: n.path, title: heading || n.title, note: n.title, kind: "subtopic" });
    }
  }
  return { byId, list };
}

const pad = (n: string) => String(Number(n)).padStart(2, "0");

export type IdQuery =
  | { kind: "exact"; id: string }
  | { kind: "chapter"; prefix: string } // "pol4" → pol4-*
  | { kind: "subject"; letters: string } // "pol" → pol*-*
  | { kind: "suffix"; letters: string; n: string }; // "pol-07" → pol*-07

/** How to read a search box text as an ID, or null when it does not look like one. */
export function parseIdQuery(q: string): IdQuery | null {
  const s = q.trim().toLowerCase();
  let m = s.match(/^([a-z]{1,6})\s*(\d{1,2})\s*[-\s.]\s*(\d{1,3})$/);
  if (m) return { kind: "exact", id: `${m[1]}${Number(m[2])}-${pad(m[3])}` };
  m = s.match(/^([a-z]{2,6})\s*-\s*(\d{1,3})$/);
  if (m) return { kind: "suffix", letters: m[1], n: pad(m[2]) };
  m = s.match(/^([a-z])\s*-?\s*(\d{1,2})$/);
  if (m) return { kind: "exact", id: `${m[1]}${pad(m[2])}` }; // c5 → c05 (a topic); falls back to a chapter below
  m = s.match(/^([a-z]{2,6})\s*(\d{1,2})$/);
  if (m) return { kind: "chapter", prefix: `${m[1]}${Number(m[2])}` };
  m = s.match(/^([a-z]{2,6})$/);
  if (m) return { kind: "subject", letters: m[1] };
  return null;
}

/** The IDs a query asks for: one for an exact ID, a list for a chapter, subject or subtopic number. */
export function findIds(ix: IdIndex, q: string): IdEntry[] {
  const p = parseIdQuery(q);
  if (!p) return [];
  if (p.kind === "exact") {
    const e = ix.byId.get(p.id);
    if (e) return [e];
    const one = p.id.match(/^([a-z])(\d{2})$/); // "a3" may also be a chapter ("a3-01")
    return one ? ix.list.filter((x) => x.id.startsWith(`${one[1]}${Number(one[2])}-`)) : [];
  }
  const lettersOf = (id: string) => id.match(/^[a-z]+/)![0];
  if (p.kind === "chapter") return ix.list.filter((x) => x.id.startsWith(p.prefix + "-"));
  if (p.kind === "suffix") return ix.list.filter((x) => x.kind === "subtopic" && lettersOf(x.id) === p.letters && x.id.endsWith("-" + p.n));
  return ix.list.filter((x) => lettersOf(x.id) === p.letters);
}
