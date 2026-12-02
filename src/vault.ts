// ---------------------------------------------------------------------------
// Vault sync — the notes come straight from the vault's GitHub repository.
//
// Text (notes, pages, .reader/config.json, .reader/media.json) is read from git
// with a read-only token; big files (audio, PDFs) stay in Google Drive and are
// found through .reader/media.json. Only files whose git blob changed since the
// last sync are downloaded, so a normal sync is one or two small requests.
// ---------------------------------------------------------------------------

import { get, set, del, keys, delMany } from "idb-keyval";

export interface VaultConf {
  repo: string; // "owner/name"
  branch: string;
  token: string; // fine-grained token: Contents → read-only, this repo only
}
export interface VaultConfig {
  version: number;
  git?: { repo?: string; branch?: string }; // the vault's own repository, offered to devices without git
  areas: { id: string; title: string; folder: string; home?: string; chapterTable?: string }[];
  skip: string[];
  text: string[];
  media: { index: string; audioRoot: string; files: string; binary: string[] };
  player?: Record<string, unknown>;
  plan?: { notes: string[]; holidays?: string };
  progress?: { folder: string; saveByDefault?: boolean };
  sources?: { drive: { id: string; folder: string; types: string[]; sync: "on-demand" | "keep" | "ahead"; library?: boolean }[]; legacyBooks?: string }; // library: a Drive folder of books shown in the Library (driveShelf.ts)
  devices?: { folder: string };
  lan?: { enabled: boolean; port: number; service: string };
  practice?: { folder: string; runners?: string[]; topics?: { folderPattern: string; notes: string } };
}
export interface VaultData {
  repo: string;
  branch: string;
  commit: string;
  synced: number;
  files: Record<string, { sha: string; text: string; big?: boolean }>;
  rules?: number; // WANTED_RULES the copy was made with
}
// Bump when wanted() changes, so the next sync takes a full pass even if the branch has not moved.
// 2 (1 Dec 2026): every .md note in the vault, like Obsidian shows them, not only the areas' folders.
export const WANTED_RULES = 2;

const CONF_KEY = "vault:conf";
const DATA_KEY = "vault:data";
// The vault's Reader folder, like Obsidian's .obsidian/: everything a device needs to set itself up.
// ".learn/" is the name used before 30 Nov 2026 and is still read.
export const CONFIG_DIRS = [".reader", ".learn"];
export const CONFIG_PATHS = CONFIG_DIRS.map((d) => `${d}/config.json`);
/** The config file of a synced vault copy (".reader/config.json", else the old ".learn/config.json"). */
export const configPathIn = (files: Record<string, unknown>) => CONFIG_PATHS.find((p) => p in files) || CONFIG_PATHS[0];
const MAX_FILE = 8e6; // larger text files are left out
const PARALLEL = 6;
const TIMEOUT = 30000; // per request: a stalled request fails instead of hanging the sync

export function vaultConf(): VaultConf | null {
  try {
    const c = JSON.parse(localStorage.getItem(CONF_KEY) || "null");
    return c?.repo && c?.token ? c : null;
  } catch {
    return null;
  }
}
export function setVaultConf(c: VaultConf | null) {
  if (c) localStorage.setItem(CONF_KEY, JSON.stringify(c));
  else localStorage.removeItem(CONF_KEY);
}
export async function forgetVault() {
  setVaultConf(null);
  await del(DATA_KEY);
  await delMany((await keys()).filter((k) => String(k).startsWith(BIG_KEY)));
}

// Large files (the HTML pages with pictures inside: about half of the vault's bytes) are kept under their own
// key and read only when one is opened. Reading the whole vault copy at every start stays small.
const BIG = 200_000; // characters
const BIG_KEY = "vault:big:";
// Only pages: the library reads every other file (.reader/media.json is 0.5 MB) when it is built.
const apart = (path: string, text: string) => path.endsWith(".html") && text.length > BIG;
export async function loadVault(): Promise<VaultData | undefined> {
  const v = await get<VaultData>(DATA_KEY);
  if (!v) return v;
  let changed = false;
  for (const [path, f] of Object.entries(v.files)) {
    if (!f.big && apart(path, f.text)) {
      // copies saved before large pages had their own key: move them out once
      await set(BIG_KEY + f.sha, f.text);
      f.text = "";
      f.big = true;
      changed = true;
    } else if (f.big && !path.endsWith(".html")) {
      // a non-page file stored apart by an earlier version: bring it back
      f.text = (await get<string>(BIG_KEY + f.sha)) ?? "";
      delete f.big;
      changed = true;
    }
  }
  if (changed) await set(DATA_KEY, v);
  return v;
}
/** The text of a file kept under its own key (see BIG). */
export async function bigText(sha: string): Promise<string> {
  return (await get<string>(BIG_KEY + sha)) ?? "";
}

// dev only: ?ghApi=<url> points the sync at a local stand-in for api.github.com
function apiBase(): string {
  const dev = (import.meta as any).env?.DEV;
  return (dev && new URLSearchParams(location.search).get("ghApi")) || "https://api.github.com";
}

async function gh(
  c: VaultConf,
  path: string,
  raw = false,
  opts: { method?: string; body?: unknown; allow404?: boolean; write?: boolean } = {},
): Promise<Response> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT);
  try {
    const r = await fetch(`${apiBase()}/repos/${c.repo}${path}`, {
      method: opts.method || "GET",
      headers: {
        Authorization: `Bearer ${c.token}`,
        Accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(opts.body ? { "Content-Type": "application/json" } : {}),
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      signal: ctl.signal,
      cache: "no-store",
    });
    if (r.status === 401) throw new Error("GitHub token not accepted. Make a new one (⚙).");
    if (r.status === 403 && r.headers.get("x-ratelimit-remaining") === "0")
      throw new Error("GitHub rate limit reached. Try again in an hour.");
    if (opts.write && (r.status === 403 || r.status === 404))
      throw new Error("The GitHub token can only read. To save progress, give it Contents: Read and write (⚙).");
    if (r.status === 404 && opts.allow404) return r;
    if (r.status === 404) throw new Error(`GitHub: ${c.repo} not found, or the token cannot read it.`);
    if (opts.write && (r.status === 409 || r.status === 422)) return r; // stale sha: the caller retries
    if (!r.ok) throw new Error(`GitHub error ${r.status}`);
    return r;
  } catch (e: any) {
    if (e?.name === "AbortError") throw new Error("GitHub did not answer in time.");
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** Glob with * and ** (enough for config patterns like "*.md"). */
function globRe(p: string): RegExp {
  const s = p.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\0").replace(/\*/g, "[^/]*").replace(/\0/g, ".*");
  return new RegExp(`(^|/)${s}$`, "i");
}

export function wanted(cfg: VaultConfig, path: string): boolean {
  if (CONFIG_DIRS.some((d) => path.startsWith(d + "/"))) return path.endsWith(".json");
  const pf = cfg.progress?.folder;
  if (pf && path.startsWith(pf + "/")) return path.endsWith(".md");
  if (cfg.practice?.runners?.includes(path)) return true; // the practice app's test drivers (driver.py, driver.js, viz)
  const pr = cfg.practice?.folder;
  if (pr && path.startsWith(pr + "/"))   // problem folders: metadata, statement, tests, code (large tests stay out)
    return !cfg.media.binary.some((b) => globRe(b).test(path)) && /\.(json|md|java|py|js|rs)$/.test(path);
  const parts = path.split("/");
  if (parts.slice(0, -1).some((d) => d.startsWith(".") || cfg.skip.includes(d))) return false;
  // outside the areas: every note (Home.md, README.md, tools/…), but not pages, data or code
  if (!cfg.areas.some((a) => path.startsWith(a.folder + "/"))) return path.endsWith(".md");
  if (cfg.media.binary.some((b) => globRe(b).test(path))) return false;
  return cfg.text.some((t) => globRe(t).test(path));
}

/**
 * Bring the local copy up to date with the branch head.
 * Returns how many files came down and whether anything changed.
 */
export async function syncVault(
  onProgress?: (done: number, total: number) => void,
): Promise<{ changed: number; removed: number; upToDate: boolean; data: VaultData }> {
  const c = vaultConf();
  if (!c) throw new Error("Vault not set up. Add the GitHub repository and token (⚙).");
  let data = (await loadVault()) || null; // loadVault also repairs how large files are stored
  if (data && (data.repo !== c.repo || data.branch !== c.branch)) data = null;

  const br = await (await gh(c, `/branches/${encodeURIComponent(c.branch)}`)).json();
  const commit: string = br.commit.sha;
  const treeSha: string = br.commit.commit.tree.sha;
  if (data && data.commit === commit && data.rules === WANTED_RULES) return { changed: 0, removed: 0, upToDate: true, data };

  const tree = await (await gh(c, `/git/trees/${treeSha}?recursive=1`)).json();
  if (tree.truncated) console.warn("vault: git tree listing was truncated; some files may be missing");
  const blobs = new Map<string, { sha: string; size: number }>();
  for (const e of tree.tree as { path: string; type: string; sha: string; size?: number }[])
    if (e.type === "blob") blobs.set(e.path, { sha: e.sha, size: e.size || 0 });

  const old = data?.files || {};
  const files: VaultData["files"] = {};
  const fetchText = async (path: string) =>
    (await gh(c, `/git/blobs/${blobs.get(path)!.sha}`, true)).text();

  // the config decides which files are wanted, so it comes first
  const CONFIG_PATH = CONFIG_PATHS.find((p) => blobs.has(p)) || CONFIG_PATHS[0];
  const cfgEntry = blobs.get(CONFIG_PATH);
  if (!cfgEntry) throw new Error(`.reader/config.json is missing in ${c.repo}@${c.branch}.`);
  files[CONFIG_PATH] =
    old[CONFIG_PATH]?.sha === cfgEntry.sha ? old[CONFIG_PATH] : { sha: cfgEntry.sha, text: await fetchText(CONFIG_PATH) };
  const cfg = JSON.parse(files[CONFIG_PATH].text) as VaultConfig;

  const todo: string[] = [];
  for (const [path, b] of blobs) {
    if (path === CONFIG_PATH || !wanted(cfg, path) || b.size > MAX_FILE) continue;
    if (old[path]?.sha === b.sha) files[path] = old[path];
    else todo.push(path);
  }
  let done = 0;
  onProgress?.(0, todo.length);
  const queue = [...todo];
  await Promise.all(
    Array.from({ length: Math.min(PARALLEL, queue.length) }, async () => {
      for (let p = queue.shift(); p; p = queue.shift()) {
        const sha = blobs.get(p)!.sha;
        const text = await fetchText(p);
        if (apart(p, text)) {
          await set(BIG_KEY + sha, text);
          files[p] = { sha, text: "", big: true };
        } else files[p] = { sha, text };
        onProgress?.(++done, todo.length);
      }
    }),
  );
  const removed = Object.keys(old).filter((p) => !files[p]).length;
  const changed = todo.length + (old[CONFIG_PATH]?.sha === cfgEntry.sha ? 0 : 1);
  data = { repo: c.repo, branch: c.branch, commit, synced: Date.now(), files, rules: WANTED_RULES };
  await set(DATA_KEY, data);
  // drop large-file copies that no file points to any more
  const live = new Set(Object.values(files).filter((f) => f.big).map((f) => BIG_KEY + f.sha));
  await delMany((await keys()).filter((k) => String(k).startsWith(BIG_KEY) && !live.has(String(k))));
  return { changed, removed, upToDate: false, data };
}

const b64 = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};
const encPath = (p: string) => p.split("/").map(encodeURIComponent).join("/");

/**
 * Write one file in the progress folder as one commit (GitHub Contents API).
 * Reader writes nothing else: any other path is refused here, whatever the token allows.
 * The local copy is updated too, so the next sync does not download the file again.
 */
export async function putProgressFile(folder: string, path: string, text: string, message: string, ext = ".md"): Promise<string> {
  const c = vaultConf();
  if (!c) throw new Error("Vault not set up (⚙).");
  // Reader writes exactly two kinds of file: <progress folder>/<device>.md and .reader/devices/<device>.json
  const base = folder.replace(/\/$/, "");
  const allowed = ext === ".md" ? !!base && !base.startsWith(".") && !base.includes("/") : ext === ".json" && base === ".reader/devices";
  const rest = path.slice(base.length + 1);
  if (!base || !allowed || !path.startsWith(base + "/") || !path.endsWith(ext) || rest.includes("/") || path.includes(".."))
    throw new Error(`Refusing to write ${path}: Reader writes only Progress/<device>.md and .reader/devices/<device>.json.`);
  const url = `/contents/${encPath(path)}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const cur = await gh(c, `${url}?ref=${encodeURIComponent(c.branch)}`, false, { allow404: true });
    const sha = cur.status === 404 ? undefined : (await cur.json()).sha;
    const r = await gh(c, url, false, {
      method: "PUT",
      write: true,
      body: { message, content: b64(text), branch: c.branch, ...(sha ? { sha } : {}) },
    });
    if (r.status === 409 || r.status === 422) continue; // someone moved the file between our two calls
    const j = await r.json();
    const data = await get<VaultData>(DATA_KEY);
    if (data && data.repo === c.repo && data.branch === c.branch) {
      data.files[path] = { sha: j.content.sha, text };
      await set(DATA_KEY, data);
    }
    return j.commit?.sha || "";
  }
  throw new Error("GitHub kept rejecting the progress file; try again later.");
}

/** Whether another device's copy may replace this one: same repository and branch, newer, complete enough. */
export function shouldAdopt(
  mine: { repo: string; branch: string; commit: string; synced: number; files: Record<string, unknown> },
  other: { repo: string; branch: string; commit: string; synced: number; files: Record<string, unknown> },
): boolean {
  if (mine.repo !== other.repo || mine.branch !== other.branch) return false;
  if (mine.commit === other.commit || other.synced <= mine.synced) return false;
  // guard rails: never let a partial or broken copy empty this device's library
  if (!CONFIG_PATHS.some((p) => p in other.files)) return false;
  return Object.keys(other.files).length >= Object.keys(mine.files).length / 2;
}

/** Whether a device with no copy may start from this one: it names a repository and is a real vault copy. */
export function canStartFrom(other: { repo: string; branch: string; commit: string; files: Record<string, unknown> }): boolean {
  return !!other.repo && !!other.branch && !!other.commit && CONFIG_PATHS.some((p) => p in other.files) && Object.keys(other.files).length >= 20;
}

/**
 * Same-Wi-Fi sync (phase E): bring this device's copy up to another device's newer copy of the same repository
 * and branch, without GitHub. `fetchText(path)` reads one file from the other device. Large pages are kept apart
 * as after a GitHub sync. Returns how many files came over, or null when the other copy is not newer.
 */
export async function adoptVaultFrom(
  other: { repo: string; branch: string; commit: string; synced: number; files: Record<string, string> },
  fetchText: (path: string) => Promise<string>,
): Promise<{ changed: number; removed: number } | null> {
  // a device with no copy yet (no GitHub) may start from a paired device's copy, behind the same guard rails
  const mine = (await loadVault()) || { repo: other.repo, branch: other.branch, commit: "", synced: 0, files: {} };
  const fresh = !mine.commit;
  if (fresh ? !canStartFrom(other) : !shouldAdopt(mine, other)) return null;
  const files: VaultData["files"] = {};
  let changed = 0;
  for (const [path, sha] of Object.entries(other.files)) {
    const old = mine.files[path];
    if (old && old.sha === sha) {
      files[path] = old;
      continue;
    }
    const text = await fetchText(path);
    if (apart(path, text)) {
      await set(BIG_KEY + sha, text);
      files[path] = { sha, text: "", big: true };
    } else files[path] = { sha, text };
    changed++;
  }
  const removed = Object.keys(mine.files).filter((p) => !(p in files)).length;
  await set(DATA_KEY, { ...mine, commit: other.commit, synced: other.synced, files });
  return { changed, removed };
}

/** The note changed in git since it was opened: `theirs` is the newer text, `sha` its blob. */
export class NoteConflict extends Error {
  constructor(public sha: string, public theirs: string) {
    super("This note changed on another device since you opened it.");
  }
}

/** Whether Reader may write this path as a note edit: an existing .md note, outside hidden folders. */
export function editablePath(path: string, files: Record<string, unknown>): boolean {
  return path.endsWith(".md") && !path.includes("..") && !path.split("/").some((d) => !d || d.startsWith(".")) && path in files;
}

/**
 * Save an edited note as one commit (GitHub Contents API), only if git still holds the copy it was opened from
 * (`baseSha`). When another device changed it first, nothing is written and NoteConflict carries the newer text,
 * so no edit is ever overwritten by surprise. `force` writes over the newer copy (the user chose "keep mine").
 */
export async function putNoteFile(path: string, text: string, baseSha: string, message: string, force = false): Promise<{ sha: string; commit: string }> {
  const c = vaultConf();
  if (!c) throw new Error("Vault not set up (⚙).");
  const data = await get<VaultData>(DATA_KEY);
  if (!data || !editablePath(path, data.files)) throw new Error(`Refusing to write ${path}: Reader edits only notes (.md) that are in the vault.`);
  const url = `/contents/${encPath(path)}`;
  const cur = await gh(c, `${url}?ref=${encodeURIComponent(c.branch)}`, false, { allow404: true });
  if (cur.status === 404) throw new Error(`${path} is no longer in git (moved or deleted on another device).`);
  const j0 = await cur.json();
  if (j0.sha !== baseSha && !force) {
    const theirs = j0.content
      ? new TextDecoder().decode(Uint8Array.from(atob(String(j0.content).replace(/\s/g, "")), (ch) => ch.charCodeAt(0)))
      : await (await gh(c, `/git/blobs/${j0.sha}`, true)).text(); // over 1 MB: the Contents API leaves the text out
    throw new NoteConflict(j0.sha, theirs);
  }
  const r = await gh(c, url, false, { method: "PUT", write: true, body: { message, content: b64(text), branch: c.branch, sha: j0.sha } });
  if (r.status === 409 || r.status === 422) throw new Error("GitHub refused the save (the note changed just now). Try again.");
  if (r.status === 403 || r.status === 401) throw new Error("The GitHub token cannot write. Give it Contents: read and write (Settings → Sync).");
  const j = await r.json();
  data.files[path] = { sha: j.content.sha, text };
  await set(DATA_KEY, data);
  return { sha: j.content.sha, commit: j.commit?.sha || "" };
}

/** Whether Reader may create this path as a new note: a .md file outside hidden folders that is not in the vault yet. */
export function newNotePath(path: string, files: Record<string, unknown>): boolean {
  return path.endsWith(".md") && path.length > 3 && !path.includes("..") && !path.split("/").some((d) => !d.trim() || d.startsWith(".")) && !(path in files);
}

/** Create a new note as one commit. Fails when the path is taken (in this copy or in git), so nothing is overwritten. */
export async function createNoteFile(path: string, text: string, message: string): Promise<{ sha: string; commit: string }> {
  const c = vaultConf();
  if (!c) throw new Error("Vault not set up (⚙).");
  const data = await get<VaultData>(DATA_KEY);
  if (!data || !newNotePath(path, data.files)) throw new Error(`Cannot create ${path}: a note of that name is already there, or the name is not allowed.`);
  const url = `/contents/${encPath(path)}`;
  const cur = await gh(c, `${url}?ref=${encodeURIComponent(c.branch)}`, false, { allow404: true });
  if (cur.status !== 404) throw new Error(`${path} is already in git (made on another device). Sync, then open it.`);
  const r = await gh(c, url, false, { method: "PUT", write: true, body: { message, content: b64(text), branch: c.branch } });
  if (r.status === 409 || r.status === 422) throw new Error(`${path} was made on another device just now. Sync, then open it.`);
  if (r.status === 403 || r.status === 401) throw new Error("The GitHub token cannot write. Give it Contents: read and write (Settings → Sync).");
  const j = await r.json();
  data.files[path] = { sha: j.content.sha, text };
  await set(DATA_KEY, data);
  return { sha: j.content.sha, commit: j.commit?.sha || "" };
}

/** The git blob a note was synced at (the base of an edit) and its text. */
export async function noteSource(path: string): Promise<{ sha: string; text: string } | null> {
  const f = (await get<VaultData>(DATA_KEY))?.files[path];
  return f ? { sha: f.sha, text: f.big ? await bigText(f.sha) : f.text } : null;
}
