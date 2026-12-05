// ---------------------------------------------------------------------------
// Skip parts of a note while reading: "Beyond the book", "More details", answers, questions, introductions,
// "what's in this chapter" overviews … Each part is found by what the vault already writes:
//   * a callout's title (📘 The essentials, 🔍 Beyond the book, 📚 More details, ✅ Quick self-test …);
//   * a heading (## Contents, #### Chapter 4 at a glance, ## 7. Mains practice questions …), which covers the
//     heading and everything under it up to the next heading of the same or a higher level;
//   * the lead text after the H1, after "## Chapter N …" and after "### Part I …" (introductions);
//   * "**Answers:** …" inside a box or a paragraph (blurred, not hidden: tap to see).
// A skipped part leaves a one-line marker ("⤼ Skipped · More details — tap to show") unless markers are off.
// Settings are per device in localStorage "notes:skip" and shared with the user's other devices (study.ts SECTIONS).
// The pure parts (calloutKind, headingKind) are tested on the real vault: node scripts/test-note-skip.mts
// ---------------------------------------------------------------------------

export type SkipKind =
  | "beyond" | "more" | "thennow" | "intro" | "overview" | "sources" | "mains" | "prelims" | "inshort" | "qa" | "answers";

export const SKIP_KINDS: { id: SkipKind; label: string; hint: string; group: string }[] = [
  { id: "beyond", label: "Beyond the book", hint: "🔍 Beyond the book boxes and sections", group: "Content" },
  { id: "more", label: "More details", hint: "📚 More details: further reading", group: "Content" },
  { id: "thennow", label: "Then → now", hint: "🔗 links to recent times", group: "Content" },
  { id: "intro", label: "Introductions", hint: "the opening text of the note, a chapter and each Part", group: "Orientation" },
  { id: "overview", label: "What's in this chapter", hint: "Contents, layout boxes, at a glance, mind maps, maps of Articles", group: "Orientation" },
  { id: "sources", label: "Sources and resources", hint: "sources and links, resource maps, topper resources", group: "Orientation" },
  { id: "mains", label: "Mains: how to write it", hint: "✍️ Mains boxes", group: "Exam" },
  { id: "prelims", label: "Prelims: what they ask", hint: "🎯 Prelims boxes", group: "Exam" },
  { id: "inshort", label: "In short", hint: "🧾 In short summaries", group: "Exam" },
  { id: "qa", label: "Questions and self-tests", hint: "self-tests, PYQ lists, MCQs, practice and current-affairs questions, flashcards", group: "Practice" },
  { id: "answers", label: "Answers (tap to see)", hint: "answers and model answers are blurred until you tap them", group: "Practice" },
];
const LABEL = Object.fromEntries(SKIP_KINDS.map((k) => [k.id, k.label])) as Record<SkipKind, string>;

export const SKIP_PRESETS: { id: string; label: string; kinds: SkipKind[] }[] = [
  { id: "all", label: "Show everything", kinds: [] },
  { id: "book", label: "Book only", kinds: ["beyond", "more", "thennow", "sources"] },
  { id: "revise", label: "Quick revision", kinds: ["beyond", "more", "intro", "overview", "sources", "qa"] },
  { id: "practice", label: "Practice (hide answers)", kinds: ["answers"] },
];

/** Lower case, no emoji, no Markdown marks, no leading "4." / "14.3" numbering. */
export function clean(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}️‍]/gu, "")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .replace(/^\d+(\.\d+)*\.?\s+/, "");
}

/** Which kind a callout is, from its title and type (`[!check]` …). */
export function calloutKind(title: string, type = ""): SkipKind | null {
  const t = clean(title);
  if (/beyond the book/.test(t)) return "beyond";
  if (/^(more details|further reading|deeper reading)\b/.test(t)) return "more";
  if (/^then\s*(→|->|to)\s*now\b/.test(t)) return "thennow";
  if (/^mains\b.*\bhow to write\b/.test(t)) return "mains";
  if (/^prelims\b.*\bwhat they ask\b/.test(t)) return "prelims";
  if (/^in short\b/.test(t)) return "inshort";
  if (/^answers?\b|\banswer key\b|^model answer/.test(t)) return "answers";
  // boxes titled "… at a glance" inside a subtopic are study tables, so only layout and contents boxes count here
  if (/\bis laid out\b|\bin this chapter\b|\bwhat'?s in (this|the) (chapter|book|note)\b|^contents\b|^read in this order\b|^how to use this\b/.test(t))
    return "overview";
  if (/\bresource map\b|^where to look\b|\bsources used\b|^saved in this vault\b|^topper resources\b|^sources( and links)?$|^sources for this topic\b/.test(t)) return "sources";
  if (type.toLowerCase() === "check" || /self-test|\bquestions\b|\bmcqs?\b|\bquiz\b|\bpyqs?\b|inference sets|fact traps|test yourself/.test(t))
    return "qa";
  return null;
}

/** Which kind a heading's section is; `lead` = the text right under it is an introduction. */
export function headingKind(text: string): { kind: SkipKind | null; lead: boolean } {
  const t = clean(text);
  // a subtopic (A6., B11. …, or "9. A6 · …" since 5 Dec 2026) is core content, whatever its title says ("… at a glance")
  if (/^[a-z]{1,2}\d+(?:\.|\s*·)\s/.test(t)) return { kind: null, lead: false };
  const lead = /^chapter \d+\s*[—–:-]/.test(t) || /^part [ivxlc]+\s*[—–:-]/.test(t);
  if (/beyond the book/.test(t)) return { kind: "beyond", lead: false };
  if (/^(more details|further reading|deeper reading)\b/.test(t)) return { kind: "more", lead: false };
  if (/^(table of )?contents$/.test(t) || /\bat a glance\b|\bmind map\b|\barticle map\b|\bin this chapter\b|\bwhat'?s in this\b|\bchapter map\b|\bis laid out\b/.test(t))
    return { kind: "overview", lead: false };
  if (/^(sources and links|sources|topper resources|resources|reading list)\b/.test(t)) return { kind: "sources", lead: false };
  if (/previous-year questions|^pyqs?\b|tricky questions|practice questions|current affairs questions|^flashcards$|self-test|^quiz\b|\bmcqs\b/.test(t))
    return { kind: "qa", lead: false };
  if (/^(introduction|intro|about this (note|chapter))\b/.test(t)) return { kind: "intro", lead: false };
  return { kind: null, lead };
}

// ---- the open note --------------------------------------------------------------------------------------------
interface Unit {
  kind: SkipKind;
  title: string;
  els: HTMLElement[];
  open: boolean; // shown although its kind is skipped (tapped)
}
const UNITS = new WeakMap<HTMLElement, Unit[]>();

export interface SkipSettings {
  kinds: SkipKind[];
  marks: boolean; // a one-line marker where something is skipped
}
const KEY = "notes:skip";
export function skipSettings(): SkipSettings {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || "{}");
    const ok = new Set(SKIP_KINDS.map((k) => k.id));
    return { kinds: Array.isArray(s.kinds) ? s.kinds.filter((k: SkipKind) => ok.has(k)) : [], marks: s.marks !== false };
  } catch {
    return { kinds: [], marks: true };
  }
}
export function setSkipSettings(p: Partial<SkipSettings>) {
  localStorage.setItem(KEY, JSON.stringify({ ...skipSettings(), ...p }));
}

/** Find the skippable parts of a decorated note (call after the callouts are built). */
export function markSkips(root: HTMLElement) {
  const units: Unit[] = [];
  const stack: { level: number; unit: Unit | null }[] = [];
  let lead: Unit | null = null;
  for (const el of [...root.children] as HTMLElement[]) {
    const m = /^H([1-6])$/.exec(el.tagName);
    if (m) {
      const level = Number(m[1]);
      lead = null;
      while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
      const text = (el.textContent || "").trim();
      const h = headingKind(text);
      const unit = h.kind ? { kind: h.kind, title: text, els: [] as HTMLElement[], open: false } : null;
      if (unit) units.push(unit);
      stack.push({ level, unit });
      for (const s of stack) s.unit?.els.push(el);
      if (level === 1 || h.lead) {
        lead = { kind: "intro", title: level === 1 ? "Introduction" : `Introduction: ${text}`, els: [], open: false };
        units.push(lead);
      }
      continue;
    }
    for (const s of stack) s.unit?.els.push(el);
    // the breadcrumb (↑ Start Here · …) stays: it is how you move around
    if (lead && !(el.tagName === "P" && /^\s*↑/.test(el.textContent || ""))) lead.els.push(el);
  }
  for (const box of root.querySelectorAll<HTMLElement>(".callout")) {
    const title = box.querySelector(":scope > .callout-title")?.textContent || "";
    const type = /callout-(\w+)/.exec(box.className)?.[1] || "";
    const k = calloutKind(title, type);
    if (k === "answers") units.push({ kind: "answers", title, els: [...box.children].filter((c) => !c.classList.contains("callout-title")) as HTMLElement[], open: false });
    else if (k) units.push({ kind: k, title, els: [box], open: false });
  }
  // "**Answers:** …" lines: blur from the bold word to the end of its block (it may sit at the end of a list item)
  for (const b of root.querySelectorAll<HTMLElement>("strong, b")) {
    if (!/^\s*answers?\b\s*[:—–-]?/i.test(b.textContent || "") || b.closest(".sk-ans")) continue;
    const parent = b.parentElement!;
    const wrap = document.createElement("span");
    wrap.className = "sk-ans";
    parent.insertBefore(wrap, b);
    for (let n: ChildNode | null = b; n; ) {
      const next: ChildNode | null = n.nextSibling;
      wrap.append(n);
      n = next;
    }
    units.push({ kind: "answers", title: "Answers", els: [wrap], open: false });
  }
  UNITS.set(root, units.filter((u) => u.els.length));
}

/** How many parts of each kind the open note has. */
export function skipCounts(root: HTMLElement): Record<SkipKind, number> {
  const c = Object.fromEntries(SKIP_KINDS.map((k) => [k.id, 0])) as Record<SkipKind, number>;
  for (const u of UNITS.get(root) || []) c[u.kind]++;
  return c;
}

/** Hide (or blur) the chosen kinds; put a marker where a part is hidden. */
export function applySkips(root: HTMLElement, s: SkipSettings = skipSettings()) {
  const units = UNITS.get(root) || [];
  const on = new Set(s.kinds);
  for (const el of root.querySelectorAll(".sk-hide, .sk-blur")) el.classList.remove("sk-hide", "sk-blur");
  for (const el of root.querySelectorAll(".sk-stub")) el.remove();
  const hidden = units.filter((u) => u.kind !== "answers" && on.has(u.kind) && !u.open);
  for (const u of hidden) for (const el of u.els) el.classList.add("sk-hide");
  units.forEach((u, i) => {
    if (u.kind !== "answers" || !on.has("answers") || u.open) return;
    for (const el of u.els) {
      el.classList.add("sk-blur");
      el.dataset.sku = String(i);
    }
  });
  if (!s.marks) return;
  for (const u of hidden) {
    const first = u.els[0];
    // inside a part that is itself skipped: its marker covers this one
    if (hidden.some((v) => v !== u && v.els.some((e) => e === first || e.contains(first))) || first.parentElement?.closest(".sk-hide")) continue;
    const stub = document.createElement("button");
    stub.type = "button";
    stub.className = "sk-stub";
    stub.dataset.sku = String(units.indexOf(u));
    const t = u.title && clean(u.title) !== clean(LABEL[u.kind]) ? `: ${u.title.replace(/\s+/g, " ").slice(0, 80)}` : "";
    stub.textContent = `⤼ Skipped · ${LABEL[u.kind]}${t}`;
    stub.title = "Tap to show this part";
    first.before(stub);
  }
}

/** A tap on a marker or a blurred answer shows that part. Returns true if it handled the tap. */
export function skipTap(root: HTMLElement, target: HTMLElement): boolean {
  const hit = target.closest<HTMLElement>(".sk-stub, .sk-blur");
  if (!hit || !root.contains(hit)) return false;
  const u = (UNITS.get(root) || [])[Number(hit.dataset.sku)];
  if (!u) return false;
  u.open = true;
  applySkips(root);
  if (u.kind !== "answers") u.els[0]?.scrollIntoView({ block: "nearest" });
  return true;
}

/** Make an element visible again if a skipped part hides it (an ID search, a link or the audio went there). */
export function revealFor(root: HTMLElement, el: HTMLElement | null): HTMLElement | null {
  if (!el || !el.closest(".sk-hide")) return el;
  for (const u of UNITS.get(root) || []) if (u.els.some((e) => e === el || e.contains(el))) u.open = true;
  applySkips(root);
  return el;
}
