// ---------------------------------------------------------------------------
// Local folders on this device (docs/SYNC-DESIGN.md §3): folders of books the user picked on the Mac or the phone.
//
// The folder list stays on this device (a path or an Android folder permission means nothing elsewhere; never in
// git). Files are not copied into the app: the Library lists them, and a book's bytes are read when it is opened or
// sent over Wi-Fi. A book id is "<file name>-<bytes>", the same id the Library and the other devices use.
// ---------------------------------------------------------------------------

export interface LocalSource {
  id: string;
  label: string; // shown on cards: "Downloads/Books"
  ref: string; // Mac: folder path · Android: folder uri (permission kept by the system)
  kind: "mac" | "android";
}
export interface LocalItem {
  id: string; // "<file name>-<bytes>"
  title: string;
  fileName: string;
  size: number;
  type: string;
  source: string; // LocalSource id
  rel: string; // path inside the folder
  ref: string; // file path (Mac) or document uri (Android)
}

const KEY = "sources:local";
const SCAN = "sources:scan"; // last scan, so the Library shows folder books at once
const CHUNK = 4 * 1024 * 1024;
const android = () => ((window as any).ReaderNative?.pickBookFolder ? (window as any).ReaderNative : null);
const tauri = () => !android() && !!((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__);
export const foldersAvailable = () => !!android() || (tauri() && /Mac/i.test(navigator.userAgent));
async function invoke<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

export function localSources(): LocalSource[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) || "[]");
  } catch {
    return [];
  }
}
const saveSources = (s: LocalSource[]) => localStorage.setItem(KEY, JSON.stringify(s));
let items: LocalItem[] = (() => {
  try {
    return JSON.parse(localStorage.getItem(SCAN) || "[]");
  } catch {
    return [];
  }
})();
export const localItems = () => items;
const listeners = new Set<() => void>();
export const onLocalChange = (f: () => void) => listeners.add(f);
const changed = () => {
  try {
    localStorage.setItem(SCAN, JSON.stringify(items));
  } catch {
    /* too many files to cache: the next scan lists them again */
  }
  for (const f of listeners) f();
};

const titleOf = (name: string) => name.replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").trim();
const toItem = (src: LocalSource, e: { name: string; rel: string; size: number; ref: string }): LocalItem => ({
  id: `${e.name}-${e.size}`,
  title: titleOf(e.name),
  fileName: e.name,
  size: e.size,
  type: (e.name.split(".").pop() || "").toLowerCase(),
  source: src.id,
  rel: e.rel,
  ref: e.ref,
});

function androidList(uri: string): Promise<{ name: string; rel: string; size: number; uri: string }[]> {
  return new Promise((ok, fail) => {
    const t = setTimeout(() => (window.removeEventListener("book-folder-list", on), fail(new Error("The folder took too long to list."))), 60_000);
    const on = (e: Event) => {
      let d = (e as CustomEvent).detail;
      if (typeof d === "string") d = JSON.parse(d);
      if (d.uri !== uri) return;
      clearTimeout(t);
      window.removeEventListener("book-folder-list", on);
      d.error ? fail(new Error(d.error)) : ok(d.items || []);
    };
    window.addEventListener("book-folder-list", on);
    android().listBookFolder(uri);
  });
}

/** List every folder again. Returns a short report. */
export async function rescan(): Promise<string> {
  const out: LocalItem[] = [];
  const problems: string[] = [];
  for (const src of localSources()) {
    try {
      if (src.kind === "android") for (const e of await androidList(src.ref)) out.push(toItem(src, { ...e, ref: e.uri }));
      else for (const e of await invoke<{ name: string; rel: string; path: string; size: number }[]>("list_dir", { path: src.ref })) out.push(toItem(src, { ...e, ref: e.path }));
    } catch (e: any) {
      problems.push(`${src.label}: ${e?.message || e}`);
    }
  }
  items = out;
  changed();
  return `${out.length} book${out.length === 1 ? "" : "s"} in ${localSources().length} folder${localSources().length === 1 ? "" : "s"}` + (problems.length ? ` · ${problems.join("; ")}` : "");
}

/** Ask the system for a folder, remember it, and list it. */
export async function addFolder(): Promise<string> {
  if (!foldersAvailable()) throw new Error("Folders can be added in the Mac and Android apps.");
  let src: LocalSource | null = null;
  if (android()) {
    src = await new Promise<LocalSource | null>((ok) => {
      const on = (e: Event) => {
        window.removeEventListener("book-folder", on);
        let d = (e as CustomEvent).detail;
        if (typeof d === "string") d = JSON.parse(d);
        ok({ id: `f${Date.now().toString(36)}`, label: d.label || "Folder", ref: d.uri, kind: "android" });
      };
      window.addEventListener("book-folder", on);
      android().pickBookFolder();
      setTimeout(() => (window.removeEventListener("book-folder", on), ok(null)), 120_000);
    });
  } else {
    const path = await invoke<string>("pick_folder", {});
    if (path) src = { id: `f${Date.now().toString(36)}`, label: path.split("/").slice(-2).join("/"), ref: path, kind: "mac" };
  }
  if (!src) return "No folder chosen.";
  const all = localSources().filter((s) => s.ref !== src!.ref);
  all.push(src);
  saveSources(all);
  return rescan();
}

export function removeFolder(id: string) {
  saveSources(localSources().filter((s) => s.id !== id));
  items = items.filter((i) => i.source !== id);
  changed();
}

/** Part of a folder book (base64 on Android, raw bytes on the Mac). */
export async function readChunk(it: LocalItem, offset: number, len: number): Promise<Uint8Array> {
  const a = android();
  if (a) {
    const b64 = a.readDocChunk(it.ref, offset, len) as string;
    const bin = atob(b64);
    const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  }
  return new Uint8Array(await invoke<ArrayBuffer>("read_file_range", { path: it.ref, offset, len }));
}
/** A whole folder book. */
export async function readAll(it: LocalItem): Promise<ArrayBuffer> {
  const out = new Uint8Array(it.size);
  let off = 0;
  while (off < it.size) {
    const part = await readChunk(it, off, CHUNK);
    if (!part.length) break;
    out.set(part, off);
    off += part.length;
  }
  if (off !== it.size) throw new Error(`Could read only ${Math.round(off / 1e6)} of ${Math.round(it.size / 1e6)} MB of ${it.fileName} (moved or changed?).`);
  return out.buffer;
}
export const labelOf = (sourceId: string) => localSources().find((s) => s.id === sourceId)?.label || "folder";
