// ---------------------------------------------------------------------------
// Drive book folders ("libraries"): any folder in My Drive where you drop books yourself. Two kinds:
//   * from the vault's .reader/config.json → sources.drive entries with "library": true (e.g. "Books"), on every device;
//   * added in the Library with "＋ Drive folder" (localStorage "sources:drive-user"; study.ts shares the list with
//     your other devices through Drive, like the other shared settings). Like local folders (localSources.ts), nothing is
// copied ahead: the Library lists every book in the folder and its subfolders, and a book is downloaded the first
// time you open it, then it is in the Library like any other book. A book id is "<file name>-<bytes>", the id the
// Library already uses, so a book you have opened is not listed twice.
// The list is kept on the device (localStorage "sources:drive-scan") so the Library shows it at once; it is listed
// again from Drive when the Library opens (at most every 10 minutes) and with ↻.
// ---------------------------------------------------------------------------

import { driveConnected, driveDownload, driveListTree } from "./gdrive";

export interface ShelfFolder {
  id: string; // config source id
  folder: string; // My Drive path ("Books")
  types: string[]; // file extensions
}
export interface ShelfItem {
  id: string; // "<file name>-<bytes>"
  driveId: string;
  title: string;
  fileName: string;
  size: number;
  type: string;
  folder: string; // the shelf folder ("Books")
  rel: string; // path inside it ("Polity/Democratic Politics.pdf")
  thumb?: string; // Drive's thumbnail of the first page (a short-lived link, refreshed with the list); the cover until it is opened
}

const SCAN = "sources:drive-scan";
const USER = "sources:drive-user";
export const BOOK_TYPES = ["epub", "pdf", "mobi", "azw", "azw3", "cbz", "txt", "fb2", "md"];
const AGE = 10 * 60_000;
let configFolders: ShelfFolder[] = [];
let folders: ShelfFolder[] = [];
/** Folders you added yourself (My Drive paths). */
export function userShelves(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(USER) || "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}
const cleanPath = (p: string) => p.trim().replace(/^\/+|\/+$/g, "").replace(/^My Drive\//i, "").replace(/\/{2,}/g, "/");
export const isConfigShelf = (folder: string) => configFolders.some((f) => f.folder === folder);
let scannedAt = 0;
let items: ShelfItem[] = (() => {
  try {
    const v = JSON.parse(localStorage.getItem(SCAN) || "null");
    scannedAt = Number(v?.at) || 0;
    return Array.isArray(v?.items) ? v.items : [];
  } catch {
    return [];
  }
})();
let busy: Promise<string> | null = null;
let lastError = "";
/** Whether a list is being read from Drive, and the last error (shown in the Library until the next success). */
export const shelfState = () => ({ busy: !!busy, error: lastError });
const listeners = new Set<() => void>();

export const shelfItems = () => items;
export const shelfFolders = () => folders;
export const onShelfChange = (f: () => void) => listeners.add(f);
const changed = () => {
  try {
    localStorage.setItem(SCAN, JSON.stringify({ at: scannedAt, items }));
  } catch {
    /* too big to keep: listed again next time */
  }
  for (const f of listeners) f();
};

/** The Drive book folders from the vault config (study.ts calls this when the config loads). */
export function setShelfFolders(list: ShelfFolder[]) {
  configFolders = list;
  refreshFolders();
}
/** Your own folders, from another device (shared settings) or this one. */
export function setUserShelves(list: string[]) {
  const clean = [...new Set(list.map(cleanPath).filter(Boolean))];
  if (JSON.stringify(clean) === JSON.stringify(userShelves())) return;
  localStorage.setItem(USER, JSON.stringify(clean));
  refreshFolders();
  window.dispatchEvent(new CustomEvent("reader-shelves-changed")); // study.ts → shared settings
}
function refreshFolders() {
  const list = [...configFolders];
  for (const f of userShelves()) if (!list.some((x) => x.folder === f)) list.push({ id: `user:${f}`, folder: f, types: BOOK_TYPES });
  const key = (l: ShelfFolder[]) => JSON.stringify(l.map((f) => [f.folder, f.types]));
  if (key(list) === key(folders)) return;
  folders = list;
  const keep = new Set(list.map((f) => f.folder));
  const before = items.length;
  items = items.filter((i) => keep.has(i.folder));
  if (items.length !== before) changed();
  else for (const f of listeners) f();
  void rescanShelf(true).catch(() => {});
}
/** Add a My Drive folder as a library. Checks that it exists; returns a message. */
export async function addShelf(path: string): Promise<string> {
  const folder = cleanPath(path);
  if (!folder) return "Type the folder's name in My Drive, for example Books or Study/Novels.";
  if (!driveConnected()) return "Connect Google Drive first (Settings → Sync).";
  if (folders.some((f) => f.folder.toLowerCase() === folder.toLowerCase())) return `${folder} is already a library.`;
  const list = await driveListTree(folder, BOOK_TYPES);
  if (list === null) return `No folder "${folder}" in My Drive.`;
  setUserShelves([...userShelves(), folder]);
  return `Added ${folder}: ${list.length} book${list.length === 1 ? "" : "s"}.`;
}
export function removeShelf(folder: string) {
  setUserShelves(userShelves().filter((f) => f !== folder));
}

const titleOf = (name: string) => name.replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").replace(/\s+-\s+libgen\.li$/i, "").trim();

/** List the folders again from Drive (skipped when the last list is fresh, unless forced). */
export function rescanShelf(force = false): Promise<string> {
  if (!folders.length || !driveConnected()) return Promise.resolve("");
  if (!force && Date.now() - scannedAt < AGE) return Promise.resolve("");
  if (busy) return busy;
  busy = (async () => {
    for (const f of listeners) f(); // the Library shows "Listing…"
    try {
      const next: ShelfItem[] = [];
      for (const f of folders) {
        const list = await driveListTree(f.folder, f.types);
        for (const e of list || [])
          next.push({
            id: `${e.name}-${e.size}`,
            driveId: e.id,
            title: titleOf(e.name),
            fileName: e.name,
            size: e.size,
            type: (e.name.split(".").pop() || "").toLowerCase(),
            folder: f.folder,
            rel: e.rel,
            thumb: e.thumb,
          });
      }
      next.sort((a, b) => a.rel.localeCompare(b.rel, undefined, { sensitivity: "base" }));
      scannedAt = Date.now();
      // the thumbnail links are signed again on every list: a list that differs only in them does not redraw the Library
      const plain = (l: ShelfItem[]) => JSON.stringify(l.map(({ thumb, ...x }) => ({ ...x, t: !!thumb })));
      const same = plain(next) === plain(items);
      items = next;
      if (!same) changed();
      else localStorage.setItem(SCAN, JSON.stringify({ at: scannedAt, items }));
      lastError = "";
      return `${next.length} book${next.length === 1 ? "" : "s"} in Drive: ${folders.map((f) => f.folder).join(", ")}.`;
    } catch (e: any) {
      lastError = /401|403|reconnect/i.test(String(e?.message || e)) ? "Google Drive needs to be reconnected (Settings → Sync)." : `Could not list your Drive libraries: ${e?.message || e}`;
      throw e;
    } finally {
      busy = null;
      for (const f of listeners) f();
    }
  })();
  return busy;
}

/** A shelf book's bytes from Drive (first open), with progress. */
export async function downloadShelfItem(it: ShelfItem, onProgress?: (done: number, total: number) => void): Promise<ArrayBuffer> {
  const blob = await driveDownload(it.driveId, (d, t) => onProgress?.(d, t || it.size));
  return blob.arrayBuffer();
}

// your own folders are known before the vault config loads
refreshFolders();
