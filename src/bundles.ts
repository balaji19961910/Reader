// ---------------------------------------------------------------------------
// Book bundles: one book in the Library for its copies, versions and volumes (the PDF and the EPUB, the 2006 and
// 2013 editions, volume 1 and 2), with its audio. Made by hand only (the user's choice, 2 Dec 2026):
//   * the vault's .reader/bundles.json, kept up to date by Claude with the "book-bundles" skill;
//   * "Bundle with…" and "Remove from bundle" in the app, saved on this device ("books:bundles") and shared with the
//     other devices through Drive (study.ts → shared settings section "bundles"). A bundle changed in the app
//     replaces the vault's bundle of the same id.
// Members are named by file name, the name the Library already shows for a book, a folder book or a Drive book.
// Audio: a Drive folder of tracks (`audio.folder`), or audio attached by hand to a member book.
// ---------------------------------------------------------------------------

export interface Bundle {
  id: string;
  title: string;
  author?: string;
  files: string[]; // member file names, in the order to show (first = the one that opens by default)
  labels?: Record<string, string>; // file name → "2013 edition", "Volume 2" …
  audio?: { folder: string; label?: string }; // My Drive path of the audio tracks
}
interface BundleFile {
  v: 1;
  bundles: Bundle[];
}

const KEY = "books:bundles";
let fromVault: Bundle[] = [];
const listeners = new Set<() => void>();
export const onBundlesChange = (f: () => void) => listeners.add(f);
const changed = () => {
  for (const f of listeners) f();
  window.dispatchEvent(new CustomEvent("reader-bundles-changed")); // study.ts → shared settings
};

function readUser(): Bundle[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(v) ? v.filter((b) => b && typeof b.id === "string" && Array.isArray(b.files)) : [];
  } catch {
    return [];
  }
}
function writeUser(list: Bundle[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    /* private mode */
  }
}
export const userBundles = () => readUser();

/** Every bundle: the vault's, with the ones changed in the app in their place. Empty bundles (one file or none) drop out. */
export function bundles(): Bundle[] {
  const user = readUser();
  const byId = new Map(fromVault.map((b) => [b.id, b]));
  for (const b of user) byId.set(b.id, b);
  return [...byId.values()].filter((b) => b.files.length > 1 || (b.files.length === 1 && b.audio));
}
const same = (a: string, b: string) => a.normalize("NFC").toLowerCase() === b.normalize("NFC").toLowerCase();
export const bundleOfFile = (fileName: string) => bundles().find((b) => b.files.some((f) => same(f, fileName))) || null;
export const bundleById = (id: string) => bundles().find((b) => b.id === id) || null;

/** The vault's .reader/bundles.json (study.ts, when the notes load). */
export function setVaultBundles(text: string | undefined | null) {
  let list: Bundle[] = [];
  try {
    const f = JSON.parse(text || "null") as BundleFile | null;
    if (f && Array.isArray(f.bundles)) list = f.bundles.filter((b) => b && typeof b.id === "string" && Array.isArray(b.files));
  } catch {
    /* a broken file: no vault bundles until it is fixed */
  }
  if (JSON.stringify(list) === JSON.stringify(fromVault)) return;
  fromVault = list;
  for (const f of listeners) f();
}
/** Bundles changed on another device (shared settings). */
export function setUserBundles(list: Bundle[]) {
  if (!Array.isArray(list) || JSON.stringify(list) === JSON.stringify(readUser())) return;
  writeUser(list);
  for (const f of listeners) f();
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "bundle";
function saveBundle(b: Bundle) {
  const user = readUser().filter((x) => x.id !== b.id);
  user.push(b);
  writeUser(user);
  changed();
}

/** Put `other` in the same bundle as `target` (a new bundle named after `target` when it has none). */
export function bundleWith(target: { fileName: string; title: string; author?: string }, other: string) {
  const cur = bundleOfFile(target.fileName);
  const from = bundleOfFile(other);
  if (cur && from && cur.id === from.id) return cur;
  // leave the old bundle first
  if (from) removeFromBundle(other);
  const b: Bundle = cur
    ? { ...cur, files: [...cur.files, other] }
    : { id: `${slug(target.title)}-${Date.now().toString(36)}`, title: target.title, author: target.author, files: [target.fileName, other] };
  saveBundle(b);
  return b;
}
export function removeFromBundle(fileName: string) {
  const b = bundleOfFile(fileName);
  if (!b) return;
  saveBundle({ ...b, files: b.files.filter((f) => !same(f, fileName)) });
}
export function renameBundle(id: string, title: string) {
  const b = bundleById(id);
  if (b && title.trim()) saveBundle({ ...b, title: title.trim() });
}

/** "EPUB", "PDF" … for a member, or its label. */
/** One short line for a bundle's copies: "2013 & 2006 editions · EPUB, PDF", "2 volumes · PDF". */
export function bundleSummary(b: Bundle): string {
  const FORMAT = /^(EPUB|PDF|MOBI|AZW3?|FB2|CBZ|CBR|TXT|DJVU|DOCX?)$/i;
  const kinds: string[] = [];
  const formats: string[] = [];
  for (const f of b.files) {
    const ext = (f.split(".").pop() || "").toUpperCase();
    if (ext && !formats.includes(ext)) formats.push(ext);
    for (const part of memberLabel(b, f).split(" · ").map((x) => x.trim()).filter(Boolean))
      if (!FORMAT.test(part) && !kinds.includes(part)) kinds.push(part);
  }
  let k = kinds.join(", ");
  if (kinds.length > 1 && kinds.every((x) => /^\S+ edition$/i.test(x))) k = `${kinds.map((x) => x.replace(/ edition$/i, "")).join(" & ")} editions`;
  else if (kinds.length > 1 && kinds.every((x) => /^volume\b/i.test(x))) k = `${kinds.length} volumes`;
  return [k, formats.join(", ")].filter(Boolean).join(" · ");
}
export function memberLabel(b: Bundle, fileName: string): string {
  const l = b.labels && Object.entries(b.labels).find(([k]) => same(k, fileName))?.[1];
  return l || (fileName.split(".").pop() || "").toUpperCase();
}
