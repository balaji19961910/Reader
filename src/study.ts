// ---------------------------------------------------------------------------
// Study library — chapters, notes, pages and audio from the whatnext vault.
//
// Notes and pages come from the vault's git repository (vault.ts); the
// audio index is .reader/media.json in the same repository, written by
// whatnext/tools/reader-library/build_library.py: per chapter its audio files
// (Drive file ids, voice, version, chapter marks mapped to subtopic IDs such as
// pol2-06). Old way, still read when no repository is set up: one Drive file,
// "Study Library/library.json.gz", that holds notes, pages and chapters.
//
// Audio plays only from local files. A small rule set decides what to keep:
// the preferred voice only, the current chapter plus the next few, a size cap,
// and finished files are removed after some days. On Android the files, the
// player and the Android Auto browse tree are native (see StudyService.kt);
// elsewhere the files live in IndexedDB and an <audio> element plays them.
// ---------------------------------------------------------------------------

import { get, set, del, keys } from "idb-keyval";
import { icon } from "./icons";
import { gunzipSync, strFromU8 } from "fflate";
import { marked } from "marked";
import { openDiagram, prepareMermaid } from "./mermaidView";
import { runQuery } from "./dataview";
import { allSchedules, grade, isNew, mergeSchedules, next as nextSched, parseCards, queue as cardQueue, schedOf, type Card, type Grade } from "./flashcards";
import { loadSyncSettings, saveSyncSettings } from "./cloud";
import { SCHEMES, applyNoteLook, decorateCode, noteLook, outlineOf, setNoteLook } from "./noteLook";
import { SKIP_KINDS, SKIP_PRESETS, applySkips, markSkips, revealFor, setSkipSettings, skipCounts, skipSettings, skipTap, type SkipKind } from "./noteSkip";
import { CODE_FONTS, NOTE_FONTS } from "./fonts";
import { applyState, collectState, getDeviceId } from "./sync";
import { mergeTests, type TestsFile } from "./testSync";
import { APP_VERSION } from "./version";
import { BUILD_ID, isWebApp } from "./webApp";
import { setShelfFolders, setUserShelves, userShelves } from "./driveShelf";
import { setUserBundles, setVaultBundles, userBundles } from "./bundles";
import { linkTarget, preparePage, type PageAssets, type PageMsg } from "./pageView";
import { buildIdIndex, findIds, parseIdQuery, type IdEntry, type IdIndex } from "./idIndex";
import { buildInventory, inventoryFingerprint, parseInventory, renderInventory, setInventories, type Inventory } from "./devices";
import { getBook as dbGetBook, listBooks } from "./db";
import { localItems, readAll as readFolderBook } from "./localSources";
import { mergeShared, type SharedFile } from "./sharedSettings";
import { neighbour, setOf } from "./audioVariants";
import { goTab, isReading, openBooks, type Tab } from "./nav";
import { alternatives, choiceOf, choose, mapPosition, typeOf, variantLabel, variantOf, type Choice } from "./audioVariants";
/** Books in the app plus books in this device's folders (not yet opened), for the device's file list. */
async function allLocalBooks() {
  const books = (await listBooks()) as any[];
  const have = new Set(books.map((b) => b.id));
  return [...books, ...localItems().filter((i) => !have.has(i.id)).map((i) => ({ id: i.id, title: i.title, fileName: i.fileName, size: i.size }))];
}
import { deviceKind } from "./devices";
import { forget as lanForget, getBook as lanGetBook, importReceived, lanAvailable, openPairing, pair as lanPair, pairedDevices, peerAudioSize, getAudio as lanGetAudio, peerGit, peerProgress, peerVaultFile, peerVaultIndex, peers as lanPeers, startLan } from "./lan";
import { adoptVaultFrom } from "./vault";
import { isCloudSynced } from "./cloud";
import { bigText, configPathIn, createNoteFile, forgetVault, loadVault, newNotePath, NoteConflict, noteSource, putNoteFile, putProgressFile, setVaultConf, syncVault, vaultConf, type VaultConfig, type VaultData } from "./vault";
import { counts as planCounts, dayStart, parseHolidays, parsePlan, today as planToday, type Holiday, type Plan as StudyPlan, type PlanItem } from "./plan";
import { LOCAL_LANGS, remoteInfo, runLocal, runRemote, warmPython, type Drivers, type Remote, type RunResult } from "./runner";
import { destroyEditor, editorCode, hasEditor, mountEditor, setEditorCode } from "./practiceEditor";
import { undoable } from "./undo";
import { parseQuestions, type Question } from "./questions";
import { applySync as applyTestSync, initTests, setAreaNames, localDrafts, onTestClick, ownResults, onTestInput, onTestKey, onTestSubmit, renderTestHome, results as testResults, startTest, subjectOf, testNote } from "./testView";
import { knownOf, level, parseOdds, priority, rollUp, type Odds, type OddsChapter, type OddsUnit } from "./examOdds";
import { DIFF_CLASS, LANG_EXT, LANG_NAME, problemsByNote, problemsFrom, show as showValue, signatureText, type Problem } from "./practice";
import { cleanDevice, deviceName, fingerprint, localTicks, mergeTicks, parseProgress, renderProgress, setDeviceName, setTick, type ProgressData } from "./progress";
import {
  driveConnect,
  driveConnected,
  driveDownload,
  driveFindByName,
  driveToken,
  hasReadAccess,
  driveFolderCount,
  driveMoveAllChildren,
  hasAppDataAccess,
  appDataRead,
  appDataWrite,
} from "./gdrive";

// ---- library types (as written by build_library.py) ----------------------
export interface Mark {
  t: number;
  title: string;
  id?: string;
}
export interface Track {
  id: string;
  name: string;
  voice: string;
  version: string | null;
  code: number;
  kind: string;
  size: number;
  duration: number;
  marks: Mark[];
  mime: string;
  sid?: string; // per-subtopic file: the subtopic it holds; the chapter's files of one kind+voice+version form a set
}
export interface Chapter {
  key: string;
  folder: string | null;
  subject: string;
  title: string;
  note: string | null;
  heading: string | null;
  idPrefix: string | null;
  pages: string[];
  order: number;
  tracks: Track[];
}
export interface Note {
  path: string;
  area: string;
  title: string;
  text: string;
  mtime: number;
}
export interface Page {
  path: string;
  area: string;
  title: string;
  html: string;
  sha?: string; // with big: the page is read from storage when opened
  big?: boolean;
}
export interface Library {
  version: number;
  built: number;
  chapters: Chapter[];
  notes: Note[];
  pages: Page[];
  vault?: { repo?: string; branch?: string }; // Drive library: the vault's repository, so a device can offer it
  config?: VaultConfig; // Drive library: .reader/config.json, for a device without git (Drive book folders …)
  bundles?: unknown; // Drive library: .reader/bundles.json
}

// ---- persisted state ------------------------------------------------------
interface StudySettings {
  voice: string; // preferred voice ("" = first in each chapter)
  keepAhead: number; // chapters after the current one to keep downloaded
  capMB: number; // auto downloads stop / old files go above this
  evictDays: number; // finished (or untouched) files are removed after this
  wifiOnly: boolean;
  autoDownload: boolean;
  rate: number;
}
interface StudyState {
  upNext: string[]; // chapter keys, in order
  current: string | null; // chapter key last played
  track: string | null; // track id last played
}
export interface Pos {
  t: number;
  dur: number;
  updated: number;
  finished?: number; // when it reached the end
}
interface DlEntry {
  size: number;
  at: number;
  manual: boolean;
  lastPlayed: number;
}

const LIB_KEY = "study:library";
const LIB_META = "study:libmeta";
const BLOB = "studyBlob:";
const DEFAULTS: StudySettings = {
  voice: "Ava",
  keepAhead: 2,
  capMB: 2048,
  evictDays: 7,
  wifiOnly: true,
  autoDownload: true,
  rate: 1,
};

function loadJSON<T>(k: string, d: T): T {
  try {
    const raw = localStorage.getItem(k);
    if (raw) return { ...d, ...JSON.parse(raw) };
  } catch {
    /* ignore */
  }
  return { ...d };
}
const saveJSON = (k: string, v: unknown) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* ignore */
  }
};

let cfg: StudySettings = loadJSON("study:settings", DEFAULTS);
let st: StudyState = loadJSON<StudyState>("study:state", { upNext: [], current: null, track: null });
let positions: Record<string, Pos> = loadJSON("study:pos", {});
let downloads: Record<string, DlEntry> = loadJSON("study:dl", {});
const saveCfg = () => saveJSON("study:settings", cfg);
const saveSt = () => saveJSON("study:state", st);
const savePos = () => saveJSON("study:pos", positions);
const saveDl = () => saveJSON("study:dl", downloads);

let lib: Library | null = null;
const trackIndex = new Map<string, { track: Track; chapter: Chapter }>();

// ---- native bridge (Android) ---------------------------------------------
const N = (): any => (window as any).ReaderNative;
const isNative = (): boolean => {
  try {
    return !!N()?.studyAvailable?.();
  } catch {
    return false;
  }
};

// ---------------------------------------------------------------------------
// Rules: which files to keep (pure — exported for tests)
// ---------------------------------------------------------------------------

// The track to play for a chapter: preferred voice, newest best edition
// (tracks arrive sorted best-first from build_library.py).
export function pickTrack(ch: Chapter, voice: string, choice?: Choice): Track | null {
  return choose(ch.tracks, voice, choice);
}

// Chapters to keep ready: the current one, then the Up next list, then the
// following chapters in library order — `ahead` of them after the current one.
export function wantedChapters(
  chapters: Chapter[],
  current: string | null,
  upNext: string[],
  ahead: number,
): Chapter[] {
  const byKey = new Map(chapters.map((c) => [c.key, c]));
  const out: Chapter[] = [];
  const add = (c?: Chapter) => {
    if (c && c.tracks.length && !out.includes(c)) out.push(c);
  };
  add(current ? byKey.get(current) : undefined);
  for (const k of upNext) if (out.length <= ahead) add(byKey.get(k));
  const sorted = [...chapters].sort((a, b) => a.order - b.order);
  let i = current ? sorted.findIndex((c) => c.key === current) : -1;
  while (out.length <= ahead && ++i < sorted.length) add(sorted[i]);
  return out;
}

export interface Plan {
  download: Track[];
  remove: string[];
}

export function planDownloads(
  library: Library,
  s: StudySettings,
  state: StudyState,
  pos: Record<string, Pos>,
  have: Record<string, DlEntry>,
  now: number,
  choices: Record<string, Choice> = {},
): Plan {
  const day = 86400000;
  const wanted: Track[] = [];
  for (const c of wantedChapters(library.chapters, state.current, state.upNext, s.keepAhead)) {
    const t = pickTrack(c, s.voice, choices[c.key]);
    if (t) for (const x of setOf(c.tracks, t)) if (!pos[x.id]?.finished) wanted.push(x); // a per-subtopic set comes whole
  }
  const wantedIds = new Set(wanted.map((t) => t.id));
  const remove: string[] = [];
  const old = (ts: number) => now - ts > s.evictDays * day;
  for (const [id, d] of Object.entries(have)) {
    if (wantedIds.has(id)) continue;
    const p = pos[id];
    const finishedOld = !!p?.finished && old(p.finished);
    const untouchedOld = !d.manual && old(Math.max(d.lastPlayed, d.at));
    if (finishedOld || untouchedOld) remove.push(id);
  }
  // size cap: oldest-played automatic downloads go first
  const cap = s.capMB * 1e6;
  let total = Object.entries(have)
    .filter(([id]) => !remove.includes(id))
    .reduce((n, [, d]) => n + d.size, 0);
  const lru = Object.entries(have)
    .filter(([id, d]) => !d.manual && !wantedIds.has(id) && !remove.includes(id))
    .sort((a, b) => Math.max(a[1].lastPlayed, a[1].at) - Math.max(b[1].lastPlayed, b[1].at));
  for (const [id, d] of lru) {
    if (total <= cap) break;
    remove.push(id);
    total -= d.size;
  }
  const download: Track[] = [];
  for (const t of wanted) {
    if (have[t.id]) continue;
    if (total + t.size > cap) break;
    download.push(t);
    total += t.size;
  }
  return { download, remove };
}

// ---------------------------------------------------------------------------
// Storage backends: native files (Android) or IndexedDB blobs
// ---------------------------------------------------------------------------

const inflight = new Map<string, { done: number; total: number; abort?: AbortController }>();
const dlWaiters = new Map<string, { ok: () => void; err: (e: Error) => void }[]>();

function dlFinished(id: string, error?: string) {
  inflight.delete(id);
  for (const w of dlWaiters.get(id) || []) error ? w.err(new Error(error)) : w.ok();
  dlWaiters.delete(id);
  rerender();
}

// Android → progress events from the native downloader.
window.addEventListener("study-dl", (e) => {
  let d: any;
  try {
    d = JSON.parse((e as CustomEvent).detail);
  } catch {
    return;
  }
  if (d.state === "progress") {
    inflight.set(d.id, { done: d.done, total: d.total });
    paintProgress(d.id);
  } else if (d.state === "done") {
    const info = trackIndex.get(d.id);
    downloads[d.id] = {
      size: d.total || info?.track.size || 0,
      at: Date.now(),
      manual: downloads[d.id]?.manual ?? false,
      lastPlayed: 0,
    };
    saveDl();
    dlFinished(d.id);
    pushCatalog();
  } else if (d.state === "error") {
    dlFinished(d.id, d.error || "download failed");
  }
});

async function download(t: Track, manual: boolean): Promise<void> {
  if (downloads[t.id]) {
    if (manual && !downloads[t.id].manual) {
      downloads[t.id].manual = true;
      saveDl();
    }
    return;
  }
  const wait = new Promise<void>((ok, err) => {
    dlWaiters.set(t.id, [...(dlWaiters.get(t.id) || []), { ok, err }]);
  });
  if (inflight.has(t.id)) return wait;
  // same Wi-Fi first: a paired device that has this track (its copy, or the Mac's Drive folder) sends it
  const peer = await audioPeer(t);
  if (peer) {
    try {
      await wifiAudio(t, peer, manual);
      toast(`Got “${t.voice} · ${typeOf(t)}” from ${peer} over Wi-Fi.`);
      return wait;
    } catch (e: any) {
      inflight.delete(t.id);
      if (/cancelled/.test(String(e?.message))) {
        dlFinished(t.id, "cancelled");
        return wait;
      }
      // fall back to Drive below
    }
  }
  const token = await driveToken();
  if (isNative()) {
    inflight.set(t.id, { done: 0, total: t.size });
    pendingManual.set(t.id, manual);
    N().studyDownload(t.id, token, t.name);
    rerender();
    return wait.then(() => {
      if (pendingManual.get(t.id) && downloads[t.id]) {
        downloads[t.id].manual = true;
        saveDl();
      }
      pendingManual.delete(t.id);
    });
  }
  const abort = new AbortController();
  inflight.set(t.id, { done: 0, total: t.size, abort });
  rerender();
  try {
    const blob = await driveDownload(
      t.id,
      (done, total) => {
        inflight.set(t.id, { done, total: total || t.size, abort });
        paintProgress(t.id);
      },
      abort.signal,
    );
    await set(BLOB + t.id, blob);
    downloads[t.id] = { size: blob.size, at: Date.now(), manual, lastPlayed: 0 };
    saveDl();
    dlFinished(t.id);
  } catch (e: any) {
    dlFinished(t.id, e?.message || String(e));
  }
  return wait;
}
const pendingManual = new Map<string, boolean>();

// ---- audio over Wi-Fi ---------------------------------------------------------------------------------------
const u8b64 = (u: Uint8Array) => {
  let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};
const macApp = () => !isNative() && !!(window as any).__TAURI_INTERNALS__ && /Mac/i.test(navigator.userAgent);
const drivePaths = new Map<string, string>(); // track id → file in Google Drive's folder on this Mac
async function tauriInvoke<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}
/** The size of a track this device can send to a paired device, or null. */
async function audioWeCanSend(id: string): Promise<number | null> {
  if (downloads[id]) {
    if (isNative()) {
      try {
        const f = (JSON.parse(N().studyFiles() || "[]") as { id: string; size: number }[]).find((x) => x.id === id);
        if (f?.size) return f.size;
      } catch {
        /* fall through */
      }
    } else {
      const b = await get<Blob>(BLOB + id);
      if (b?.size) return b.size;
    }
  }
  const info = trackIndex.get(id);
  if (info && macApp()) {
    const path = await tauriInvoke<string>("drive_audio", { audioRoot: vaultCfg?.media?.audioRoot || "UPSC Audio", name: info.track.name, size: info.track.size }).catch(() => "");
    if (path) {
      drivePaths.set(id, path);
      return info.track.size;
    }
  }
  return null;
}
async function audioChunk(id: string, off: number, len: number): Promise<Uint8Array | null> {
  if (downloads[id]) {
    if (isNative()) {
      const b = N().studyReadChunk(id, off, len) as string;
      if (b) {
        const bin = atob(b);
        const u = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
        return u;
      }
    } else {
      const blob = await get<Blob>(BLOB + id);
      if (blob) return new Uint8Array(await blob.slice(off, off + len).arrayBuffer());
    }
  }
  const path = drivePaths.get(id) || ((await audioWeCanSend(id)) ? drivePaths.get(id) : "");
  if (path) return new Uint8Array(await tauriInvoke<ArrayBuffer>("read_file_range", { path, offset: off, len }));
  return null;
}
/** The first paired device on this Wi-Fi that has the whole track. */
async function audioPeer(t: Track): Promise<string | null> {
  if (!lanAvailable()) return null;
  for (const p of pairedDevices()) {
    try {
      if ((await peerAudioSize(p, t.id)) === t.size) return p;
    } catch {
      /* not around */
    }
  }
  return null;
}
/** Copy a track from a paired device into this device's audio store (Android: the native player's files). */
async function wifiAudio(t: Track, peer: string, manual: boolean) {
  const abort = new AbortController();
  inflight.set(t.id, { done: 0, total: t.size, abort });
  rerender();
  const prog = (done: number, total: number) => {
    inflight.set(t.id, { done, total, abort });
    paintProgress(t.id);
  };
  if (isNative()) {
    N().studyPartStart(t.id);
    try {
      await lanGetAudio(peer, t.id, t.size, (off, b) => {
        if (N().studyPartWrite(t.id, off, u8b64(b)) < 0) throw new Error("chunks out of order");
      }, prog, abort.signal);
      if (!N().studyPartFinish(t.id, t.size)) throw new Error("the copy was incomplete");
    } catch (e) {
      N().studyPartAbort(t.id);
      throw e;
    }
  } else {
    const parts: Uint8Array[] = [];
    await lanGetAudio(peer, t.id, t.size, (_o, b) => void parts.push(b), prog, abort.signal);
    await set(BLOB + t.id, new Blob(parts as BlobPart[], { type: t.mime || "audio/mp4" }));
  }
  downloads[t.id] = { size: t.size, at: Date.now(), manual, lastPlayed: 0 };
  saveDl();
  dlFinished(t.id);
  pushCatalog();
}

async function removeDownload(id: string) {
  inflight.get(id)?.abort?.abort();
  if (isNative()) N().studyDelete(id);
  else await del(BLOB + id);
  delete downloads[id];
  saveDl();
  pushCatalog();
}

// Reconcile the registry with what is really on disk (files may vanish).
async function reconcileDownloads() {
  let present: Set<string>;
  if (isNative()) {
    try {
      present = new Set((JSON.parse(N().studyFiles() || "[]") as { id: string }[]).map((f) => f.id));
    } catch {
      return;
    }
  } else {
    present = new Set(
      ((await keys()) as string[])
        .filter((k) => typeof k === "string" && k.startsWith(BLOB))
        .map((k) => k.slice(BLOB.length)),
    );
  }
  let changed = false;
  for (const id of Object.keys(downloads))
    if (!present.has(id)) {
      delete downloads[id];
      changed = true;
    }
  for (const id of present)
    if (!downloads[id]) {
      downloads[id] = { size: trackIndex.get(id)?.track.size || 0, at: Date.now(), manual: false, lastPlayed: 0 };
      changed = true;
    }
  if (changed) saveDl();
}

function onWifi(): boolean {
  try {
    if (isNative()) return !!N().studyOnWifi();
  } catch {
    /* ignore */
  }
  const c = (navigator as any).connection;
  return !c?.type || c.type === "wifi" || c.type === "ethernet";
}

let rulesRunning = false;
export async function runRules(manualRun = false): Promise<string> {
  if (!lib || rulesRunning) return "";
  rulesRunning = true;
  try {
    await reconcileDownloads();
    const plan = planDownloads(lib, cfg, st, positions, downloads, Date.now(), chosen);
    for (const id of plan.remove) await removeDownload(id);
    let note = plan.remove.length ? `Removed ${plan.remove.length} old file(s). ` : "";
    if (!cfg.autoDownload && !manualRun) return note;
    if (!plan.download.length) return note + "Everything needed is downloaded.";
    if (cfg.wifiOnly && !onWifi()) return note + "Waiting for Wi-Fi to download.";
    if (!driveConnected() || !hasReadAccess()) return note + (lib && !driveConnected() ? "" : "Connect Drive to download.");
    note += `Downloading ${plan.download.length} file(s)…`;
    void (async () => {
      for (const t of plan.download) {
        try {
          await download(t, false);
        } catch {
          /* shown on the row */
        }
      }
      pushCatalog();
    })();
    return note;
  } finally {
    rulesRunning = false;
  }
}

// ---------------------------------------------------------------------------
// Library load / refresh
// ---------------------------------------------------------------------------

function indexLibrary(l: Library) {
  lib = l;
  // a device without git takes the vault's settings and book bundles from the Drive library
  if (l.config && !vaultConf()) {
    vaultCfg = l.config;
    setShelfFolders((l.config.sources?.drive || []).filter((s) => s.library).map((s) => ({ id: s.id, folder: s.folder, types: s.types })));
  }
  if (l.bundles) setVaultBundles(JSON.stringify(l.bundles));
  trackIndex.clear();
  for (const c of l.chapters) for (const t of c.tracks) trackIndex.set(t.id, { track: t, chapter: c });
  noteByStem.clear();
  for (const n of l.notes) {
    const stem = n.path.split("/").pop()!.replace(/\.md$/, "");
    noteByStem.set(stem.toLowerCase(), n);
  }
  pageByStem.clear();
  for (const p of l.pages) {
    const file = p.path.split("/").pop()!;
    pageByStem.set(file.toLowerCase(), p);
    pageByStem.set(file.replace(/\.html$/, "").toLowerCase(), p);
  }
  renderedNotes.clear();
  indexPlans(l);
  const tp = vaultCfg?.practice?.topics;
  problemsNote = tp ? problemsByNote(problems, l.notes.map((n) => n.path), tp.folderPattern, tp.notes) : new Map();
  cards = l.notes.flatMap((n) => parseCards(n.path, n.text));
  questionsCache = null;
  oddsCache = null;
  idsCache = null;
  cardsByNote.clear();
  for (const c of cards) (cardsByNote.get(c.note) || cardsByNote.set(c.note, []).get(c.note)!).push(c);
}
let cards: Card[] = [];
// ---- exam odds (examOdds.ts): the notes' 📈 lines beside your test results, in Review → Odds and on Today ----
let oddsCache: OddsChapter[] | null = null;
const oddsAll = () => (oddsCache ||= (lib?.notes || []).map((n) => parseOdds(n.path, n.title, n.text)).filter((c): c is OddsChapter => !!c));
const noteAreaOf = (path: string) => lib?.notes.find((n) => n.path === path)?.area || "";
/** The chapters with odds, in the area chips' filter (All, UPSC …). */
const oddsChapters = () => oddsAll().filter((c) => !area || noteAreaOf(c.note) === area);
type OddsLevel = "sub" | "chapter" | "subject";
type OddsSort = "next" | "o" | "c" | "pm" | "ca";
const ODDS_VIEW = "odds:view";
const oddsView = (() => {
  try {
    return { level: "sub" as OddsLevel, sort: "next" as OddsSort, subject: "", ...JSON.parse(localStorage.getItem(ODDS_VIEW) || "{}"), shown: 25 };
  } catch {
    return { level: "sub" as OddsLevel, sort: "next" as OddsSort, subject: "", shown: 25 };
  }
})();
const saveOddsView = () => {
  try {
    localStorage.setItem(ODDS_VIEW, JSON.stringify({ level: oddsView.level, sort: oddsView.sort, subject: oddsView.subject }));
  } catch {
    /* private mode */
  }
};
interface OddsRow {
  key: string; // "sid:polt4-01" · "note:<path>" · "subject:<name>"
  title: string;
  sub: string;
  subject: string;
  odds: Odds;
  qids: string[];
  note?: string;
  sid?: string;
}
function questionIdsFor(u: { sid?: string; note: string }): string[] {
  return allQuestions().filter((q) => (u.sid ? q.sid === u.sid : q.note === u.note)).map((q) => q.id);
}
function oddsRows(lv: OddsLevel, everyArea = false): OddsRow[] {
  const ch = everyArea ? oddsAll() : oddsChapters();
  if (lv === "sub")
    return ch.flatMap((c) =>
      (c.units.length ? c.units : [{ sid: "", note: c.note, heading: c.title, odds: c.odds } as OddsUnit]).map((u) => ({
        key: u.sid ? `sid:${u.sid}` : `note:${u.note}`,
        title: u.heading.replace(/^[A-Z]?\d+\.\s*/, ""),
        sub: `${c.title}${u.sid ? ` · ${u.sid}` : ""}`,
        subject: subjectOf(c.note),
        odds: u.odds,
        qids: questionIdsFor(u),
        note: c.note,
        sid: u.sid || undefined,
      })),
    );
  const chapters = ch.map((c) => ({ key: `note:${c.note}`, title: c.title, sub: `${subjectOf(c.note)} · ${c.units.length || 1} subtopic${c.units.length === 1 ? "" : "s"}`, subject: subjectOf(c.note), odds: c.odds, qids: questionIdsFor({ note: c.note }), note: c.note }));
  if (lv === "chapter") return chapters;
  const by = new Map<string, OddsRow[]>();
  for (const r of chapters) (by.get(r.subject) || by.set(r.subject, []).get(r.subject)!).push(r);
  return [...by].map(([s, rs]) => ({ key: `subject:${s}`, title: s, sub: `${rs.length} chapter${rs.length === 1 ? "" : "s"} with odds`, subject: s, odds: rollUp(rs.map((r) => r.odds)), qids: rs.flatMap((r) => r.qids) }));
}
function sortOdds(rows: OddsRow[], by: OddsSort) {
  const k = (r: OddsRow) => (by === "next" ? priority(r.odds.o, knownOf(r.qids, testResults).known) : r.odds[by]);
  return rows.map((r) => [k(r), r] as const).sort((a, b) => b[0] - a[0] || b[1].odds.o - a[1].odds.o).map(([, r]) => r);
}
function youLine(qids: string[]): string {
  const k = knownOf(qids, testResults);
  if (!k.total) return "No questions for it yet";
  if (!k.answered) return `Not tested yet · ${k.total} question${k.total === 1 ? "" : "s"}`;
  return `You: ${k.right} of ${k.total} right · ${Math.round(k.known * 100)}%${k.answered < k.total ? ` · ${k.total - k.answered} not tried` : ""}`;
}
/** "from Prelims 2011, 2014, 2015 · Mains 2013 · 3 dated news items" → "Prelims 3 years · Mains 1 year · 3 news items". */
function shortFrom(f: string): string {
  return f
    .replace(/^from\s+/, "")
    .split("·")
    .map((part) => {
      const p = part.trim();
      const ys = p.match(/\b(19|20)\d{2}\b/g);
      const m = p.match(/^(Prelims|Mains)\b/);
      return m && ys ? `${m[1]} ${ys.length} year${ys.length === 1 ? "" : "s"} (last ${ys.sort().pop()})` : p.replace("dated news items", "news items").replace("dated news item", "news item");
    })
    .join(" · ");
}
function oddsRowHtml(r: OddsRow): string {
  const k = knownOf(r.qids, testResults);
  const read = r.note ? `<button class="open-btn ghost" data-note="${esc(r.note)}"${r.sid ? ` data-sid="${esc(r.sid)}"` : ""}>Read</button>` : `<button class="open-btn ghost" data-odds="subj" data-v="${esc(r.subject)}">Subtopics</button>`;
  const test = r.qids.length ? `<button class="open-btn" data-odds="test" data-v="${esc(r.key)}">Test</button>` : "";
  return `<div class="od-row">
    <div class="od-main">
      <span class="od-title">${esc(r.title)}</span>
      <span class="od-sub">${esc(r.sub)}</span>
      <span class="od-meter"><span class="od-label">Odds</span><span class="od-bar od-odds"><span style="width:${r.odds.o}%"></span></span><b>${r.odds.o}</b><span class="od-lvl">${level(r.odds.o)}</span></span>
      <span class="od-meter"><span class="od-label">You</span><span class="od-bar od-you"><span style="width:${Math.round(k.known * 100)}%"></span></span><b>${k.answered ? Math.round(k.known * 100) + "%" : "–"}</b><span class="od-lvl"></span></span>
      <span class="od-nums">PYQ cycle ${r.odds.c} · Prelims↔Mains ${r.odds.pm} · Current affairs ${r.odds.ca}</span>
      <span class="od-you-line">${esc(youLine(r.qids))}${r.odds.from ? ` · <span class="od-from" title="${esc(r.odds.from)}">${esc(shortFrom(r.odds.from))}</span>` : ""}</span>
    </div>
    <div class="od-acts">${read}${test}</div>
  </div>`;
}
function renderOdds(body: HTMLElement) {
  const ch = oddsChapters();
  if (!ch.length) {
    body.innerHTML = `<p class="st-note">No exam odds in these notes yet. The vault's <code>upsc_scores.py</code> writes a 📈 line under each UPSC subtopic; they show here after the next sync.</p>`;
    return;
  }
  const v = oddsView;
  const all = oddsRows(v.level);
  const subjects = [...new Set(oddsRows("chapter").map((r) => r.subject))].sort();
  if (v.subject && !subjects.includes(v.subject)) v.subject = "";
  const rows = sortOdds(v.level === "subject" || !v.subject ? all : all.filter((r) => r.subject === v.subject), v.sort);
  const pill = (on: boolean, act: string, val: string, label: string) => `<button class="pill ${on ? "on" : ""}" data-odds="${act}" data-v="${esc(val)}" aria-pressed="${on}">${label}</button>`;
  const units = ch.reduce((n, c) => n + (c.units.length || 1), 0);
  const sortNames: [OddsSort, string][] = [["next", "Study next"], ["o", "Overall"], ["c", "PYQ cycle"], ["pm", "Prelims↔Mains"], ["ca", "Current affairs"]];
  body.innerHTML = `<div class="td-card hero qz-home od-hero">
      <span class="td-kicker">Exam odds · ${ch.length} chapters, ${units} subtopics</span>
      <span class="td-title">${v.sort === "next" ? "What to study next" : `Most likely by ${sortNames.find(([k]) => k === v.sort)![1].toLowerCase()}`}</span>
      <span class="td-sub">Odds 0–100: how likely UPSC is to ask it. You: your last answers to its questions. <button class="linkish" data-note="UPSC/00 Table of Contents.md" data-h="How the exam odds are worked out">How the odds are worked out</button></span>
      ${rows.some((r) => r.qids.length) ? `<div class="qz-actions"><button class="td-go qz-start" data-odds="top">▶ Test the top ${Math.min(20, rows.filter((r) => r.qids.length).length)}</button></div>` : ""}
      <div class="qz-set"><span class="qz-label">Show</span><div class="pill-row">${pill(v.level === "sub", "level", "sub", "Subtopics")}${pill(v.level === "chapter", "level", "chapter", "Chapters")}${pill(v.level === "subject", "level", "subject", "Subjects")}</div></div>
      <div class="qz-set"><span class="qz-label">Sort</span><div class="pill-row">${sortNames.map(([k, l]) => pill(v.sort === k, "sort", k, l)).join("")}</div></div>
      ${v.level !== "subject" && subjects.length > 1 ? `<div class="qz-set"><label class="qz-label" for="odds-subject">Subject</label><select id="odds-subject" class="st-input od-select" data-odds-subject><option value="">All subjects</option>${subjects.map((s) => `<option value="${esc(s)}" ${v.subject === s ? "selected" : ""}>${esc(s)}</option>`).join("")}</select></div>` : ""}
    </div>
    <div class="od-list">${rows.slice(0, v.shown).map(oddsRowHtml).join("")}</div>
    ${rows.length > v.shown ? `<button class="open-btn ghost od-more" data-odds="more">Show ${Math.min(25, rows.length - v.shown)} more (${rows.length - v.shown} left)</button>` : ""}`;
}
function oddsClick(act: string, val: string) {
  const v = oddsView;
  if (act === "level") (v.level = val as OddsLevel), (v.shown = 25);
  else if (act === "sort") (v.sort = val as OddsSort), (v.shown = 25);
  else if (act === "subj") {
    v.subject = val;
    v.shown = 25;
    if (v.level === "subject") v.level = "sub";
  } else if (act === "more") v.shown += 25;
  else if (act === "test" || act === "top") {
    const qs = allQuestions();
    if (act === "test") {
      const r = oddsRows(val.startsWith("sid:") ? "sub" : val.startsWith("subject:") ? "subject" : "chapter").find((x) => x.key === val);
      if (!r) return;
      const ids = new Set(r.qids);
      return testNote(qs.filter((q) => ids.has(q.id)), r.title);
    }
    // the top of the list: one question from each part in turn, missed and not-tried ones first
    const rows = sortOdds(v.subject ? oddsRows(v.level === "subject" ? "sub" : v.level).filter((r) => r.subject === v.subject) : oddsRows(v.level === "subject" ? "sub" : v.level), v.sort).filter((r) => r.qids.length);
    const byId = new Map(qs.map((q) => [q.id, q]));
    const pick: Question[] = [];
    const used = new Set<string>();
    for (let round = 0; pick.length < 20 && round < 5; round++)
      for (const r of rows) {
        if (pick.length >= 20) break;
        const order = [...r.qids].filter((id) => !used.has(id)).sort((a, b) => Number(testResults[a]?.last ?? -1) - Number(testResults[b]?.last ?? -1));
        const id = order[0];
        if (id && byId.has(id)) (used.add(id), pick.push(byId.get(id)!));
      }
    return startTest(pick, v.sort === "next" ? "Study next" : "Most likely");
  }
  saveOddsView();
  renderHome();
}
/** Today: the three parts most worth studying next (high odds, not known yet). */
function oddsTodayCard(): string {
  const rows = sortOdds(oddsRows("sub", true), "next").slice(0, 3); // Today ignores the area chips
  if (!rows.length) return "";
  return `<div class="td-group"><div class="td-head"><span>Likely to be asked, not known yet</span><button class="linkish" data-section="review" data-view="odds">All odds</button></div>
    ${rows
      .map((r) => `<button class="st-row" data-note="${esc(r.note!)}"${r.sid ? ` data-sid="${esc(r.sid)}"` : ""}><span class="st-row-main"><span class="st-row-title">${esc(r.title)}</span><span class="st-row-sub">Odds ${r.odds.o} (${level(r.odds.o)}) · ${esc(youLine(r.qids))} · ${esc(r.sub)}</span></span><span class="st-chev" aria-hidden="true">›</span></button>`)
      .join("")}</div>`;
}

// questions for Review → Test (questions.ts), read from the notes the first time the Test view opens
let questionsCache: (Question & { area: string })[] | null = null;
/** Every ID in the notes (subtopics "pol4-02", FAANG topics "C05"), built on first search. */
let idsCache: IdIndex | null = null;
const ids = () => (idsCache ||= buildIdIndex(lib?.notes || []));
function allQuestions() {
  if (!questionsCache && lib) questionsCache = lib.notes.flatMap((n) => parseQuestions(n.path, n.text).map((q) => ({ ...q, area: n.area })));
  return questionsCache || [];
}
/** The questions in the area filter and the search box. */
function testPool(): Question[] {
  const q = $<HTMLInputElement>("#study-q").value.trim().toLowerCase();
  return allQuestions().filter((x) => (!area || x.area === area) && (!q || `${x.q} ${x.answer} ${x.note} ${x.sid || ""}`.toLowerCase().includes(q)));
}
const cardsByNote = new Map<string, Card[]>();

// ---- practice problems (practice.ts) ---------------------------------------------------
let problems: Problem[] = [];
let problemsNote = new Map<string, Problem[]>();
let problemOpen: Problem | null = null;
let drivers: Drivers = {};
type RunLang = "python" | "javascript" | "java" | "rust";
const RUN_LANGS: RunLang[] = ["python", "javascript", "java", "rust"];
let runLang: RunLang = (localStorage.getItem("practice:lang") as RunLang) || "python";
let running = false;
const remoteConf = (): Remote | null => {
  try {
    const r = JSON.parse(localStorage.getItem("practice:remote") || "null");
    return r?.url && r?.token ? r : null;
  } catch {
    return null;
  }
};
const runLimit = () => Number(localStorage.getItem("practice:limit") || 10) * 1000;
const draftKey = (id: string, lang: string) => `practice:draft:${id}:${lang}`;
function stubCode(p: Problem, lang: RunLang): string {
  const fn = p.fn;
  if (!fn) return "";
  const names = (fn.params || []).map((x) => x.name);
  if (lang === "python") return `class Solution:\n    def ${fn.name}(self, ${names.join(", ")}):\n        pass\n`;
  if (lang === "javascript") return `function ${fn.name}(${names.join(", ")}) {\n\n}\n`;
  if (lang === "java") return `class Solution {\n    public ${signatureText(fn).replace(/^(\S+) /, "$1 ")} {\n\n    }\n}\n`;
  return "";
}
function startCode(p: Problem, lang: RunLang): string {
  return localStorage.getItem(draftKey(p.id, lang)) ?? p.code[lang] ?? p.starter[lang] ?? stubCode(p, lang);
}

// ---- plan + progress (plan.ts, progress.ts) -----------------------------------------
let vaultCfg: VaultConfig | null = null;
let plans: StudyPlan[] = [];
let holidays: Holiday[] = [];
const planItems = new Map<string, { item: PlanItem; label: string }>();
const DEFAULT_PLAN_NOTES = ["UPSC/zz Guide/Plan and Method/Reading Plan.md", "UPSC/zz Guide/Plan and Method/Study Plan.md"];
const progressFolder = () => vaultCfg?.progress?.folder || "Progress";
const itemDone = (i: PlanItem) => i.checked || !!localTicks()[i.key]?.done;

function indexPlans(l: Library) {
  plans = [];
  planItems.clear();
  const paths = vaultCfg?.plan?.notes || DEFAULT_PLAN_NOTES;
  for (const path of paths) {
    const n = l.notes.find((x) => x.path === path);
    if (!n) continue;
    const pl = parsePlan(path, n.text);
    plans.push(pl);
    for (const b of pl.blocks)
      for (const sc of b.sections)
        for (const it of sc.items) planItems.set(it.key, { item: it, label: `${it.text} · ${sc.title || b.title} (${pl.title})` });
  }
  const hp = vaultCfg?.plan?.holidays || "UPSC/zz Guide/Plan and Method/Holidays.md";
  holidays = parseHolidays(l.notes.find((x) => x.path === hp)?.text || "");
}

/** Every device's progress file in the synced vault → merged into this device (newest wins per key). */
/** Merge one device's progress into this device (newest change wins per key; furthest reading position). */
function mergeProgress(d: ProgressData): number {
  let pos = 0;
  mergeTicks(d.plan);
  mergeSchedules(d.cards);
  if (d.books && Object.keys(d.books).length)
    void applyState({ version: 1, deviceId: `git:${d.device}`, updatedAt: d.updated, books: d.books as any });
  for (const [id, p] of Object.entries(d.audio))
    if (p && typeof p.updated === "number" && (!positions[id] || p.updated > positions[id].updated)) {
      positions[id] = { t: p.t, dur: p.dur, updated: p.updated, ...(p.finished ? { finished: p.finished } : {}) };
      pos++;
    }
  return pos;
}

function mergeProgressFiles(v: VaultData, vc: VaultConfig) {
  const folder = (vc.progress?.folder || "Progress") + "/";
  let pos = 0;
  for (const [path, f] of Object.entries(v.files)) {
    if (!path.startsWith(folder)) continue;
    const d = parseProgress(f.text);
    if (!d) continue;
    pos += mergeProgress(d);
  }
  if (pos) savePos();
  // the other devices' file lists (.reader/devices/<name>.json): where each book is
  const devDir = (vc.devices?.folder || ".reader/devices") + "/";
  const invs: Inventory[] = [];
  for (const [path, f] of Object.entries(v.files)) if (path.startsWith(devDir)) { const i = parseInventory(f.text); if (i) invs.push(i); }
  setInventories(invs, cleanDevice(deviceName()));
}
const DEV_LAST = "devices:last"; // fingerprint of the file list saved last
/** Publish this device's file list to .reader/devices/<name>.json when it changed (same token, same guard). */
async function saveInventory(): Promise<void> {
  const dev = cleanDevice(deviceName());
  const inv = buildInventory(dev, await allLocalBooks(), isCloudSynced);
  const fp = inventoryFingerprint(inv);
  if (fp === localStorage.getItem(DEV_LAST)) return;
  const folder = vaultCfg?.devices?.folder || ".reader/devices";
  await putProgressFile(folder, `${folder}/${dev}.json`, renderInventory(inv), `Files: ${dev}`, ".json");
  localStorage.setItem(DEV_LAST, fp);
}

// Saving: only when the user turned it on (needs a token that may write). A burst of changes is one commit.
const PROG_WRITE = "progress:write";
const PROG_LAST = "progress:last"; // fingerprint of the last saved data
const PROG_AT = "progress:savedAt";
let progDirty = false;
let progTimer = 0;
let progSaving: Promise<string> | null = null;
let progStatus = "";
// On by default when the vault says so (.reader/config.json progress.saveByDefault); "0" = turned off on this device.
const progressOn = () => {
  const v = localStorage.getItem(PROG_WRITE);
  return !!vaultConf() && (v === "1" || (v === null && !!vaultCfg?.progress?.saveByDefault));
};
function markProgress(soonMs = 10 * 60000) {
  progDirty = true;
  if (!progressOn()) return;
  if (!progTimer || soonMs < 10 * 60000) {
    clearTimeout(progTimer);
    progTimer = window.setTimeout(() => void saveProgress(), soonMs);
  }
}
async function progressData(): Promise<ProgressData> {
  const audio: ProgressData["audio"] = {};
  for (const [id, p] of Object.entries(positions)) if (trackIndex.has(id)) audio[id] = { t: Math.round(p.t), dur: Math.round(p.dur), updated: p.updated, ...(p.finished ? { finished: p.finished } : {}) };
  let books: ProgressData["books"] = {};
  try {
    books = (await collectState()).books as ProgressData["books"]; // EPUB/PDF positions, bookmarks, highlights
  } catch {
    /* the book database is not ready: leave books out of this save */
  }
  return { v: 1, device: cleanDevice(deviceName()), updated: Date.now(), plan: { ...localTicks() }, audio, cards: allSchedules(), books };
}
export function saveProgress(force = false): Promise<string> {
  if (!progSaving) progSaving = doSaveProgress(force).finally(() => (progSaving = null));
  return progSaving;
}
async function doSaveProgress(force: boolean): Promise<string> {
  clearTimeout(progTimer);
  progTimer = 0;
  if (!progressOn()) return "Saving progress to git is off (Settings).";
  if (!lib) return "";
  const d = await progressData();
  const fp = fingerprint(d);
  if (!force && fp === localStorage.getItem(PROG_LAST)) {
    progDirty = false;
    try {
      await saveInventory(); // the file list can change without progress (a book added)
    } catch {
      /* next save tries again */
    }
    return "Progress already saved.";
  }
  const path = `${progressFolder()}/${d.device}.md`;
  const text = renderProgress(d, {
    tick: (k) => planItems.get(k)?.label || null,
    track: (id) => {
      const x = trackIndex.get(id);
      return x ? `${x.chapter.title} · ${x.track.voice}${x.track.version ? " " + x.track.version : ""} · ${x.track.kind}` : null;
    },
  });
  try {
    if (force || fp !== localStorage.getItem(PROG_LAST)) await putProgressFile(progressFolder(), path, text, `Progress: ${d.device}`);
    localStorage.setItem(PROG_LAST, fp);
    await saveInventory();
    localStorage.setItem(PROG_AT, String(Date.now()));
    progDirty = false;
    progStatus = "";
    return `Progress saved to ${path}.`;
  } catch (e: any) {
    progStatus = e?.message || String(e);
    if (/can only read/.test(progStatus)) localStorage.setItem(PROG_WRITE, "0"); // read-only token: stop trying
    return progStatus;
  }
}

// ---- setup from .reader/config.json: Drive sources, the books folder, one card for what is missing ----------
const booksFolder = () => vaultCfg?.sources?.drive?.find((s) => s.id === "books")?.folder || "";
const SETUP_MOVE = "setup:moveBooks"; // "1" = the old book folder still has the library: offer the move
/** Point the book library's Drive sync at the books source of the vault (once Drive is connected). */
async function applySources() {
  const folder = booksFolder();
  if (!folder || !driveConnected()) return;
  const s = loadSyncSettings();
  const legacy = vaultCfg?.sources?.legacyBooks || "ReaderAppData";
  let changed = false;
  if (s.provider !== "gdrive") (s.provider = "gdrive"), (changed = true);
  if (!s.auto) (s.auto = true), (changed = true);
  if (!s.content) (s.content = true), (changed = true);
  if (s.folder !== folder) {
    if (s.folder === legacy && localStorage.getItem(SETUP_MOVE) !== "0") {
      try {
        const n = await driveFolderCount(legacy);
        if (n > 0) localStorage.setItem(SETUP_MOVE, "1"); // ask before moving anything
        else (s.folder = folder), (changed = true);
      } catch {
        /* offline: decide next time */
      }
    } else (s.folder = folder), (changed = true);
  }
  if (changed) saveSyncSettings(s);
}
async function moveBooks() {
  const folder = booksFolder();
  const legacy = vaultCfg?.sources?.legacyBooks || "ReaderAppData";
  const n = await driveMoveAllChildren(legacy, folder);
  const s = loadSyncSettings();
  s.folder = folder;
  saveSyncSettings(s);
  localStorage.setItem(SETUP_MOVE, "0");
  return `Moved ${n} item${n === 1 ? "" : "s"} from ${legacy} to ${folder} in Drive.`;
}
/** The vault's repository as the config or the Drive library names it (for a device that has no git yet). */
function suggestedRepo(): { repo: string; branch: string } | null {
  const g = vaultCfg?.git?.repo ? vaultCfg.git : lib?.vault?.repo ? lib.vault : null;
  return g?.repo ? { repo: g.repo, branch: g.branch || "main" } : null;
}
/** GitHub's form for a fine-grained token, filled in as far as GitHub allows (the repository is picked there). */
function tokenUrl(repo: string): string {
  const owner = repo.split("/")[0];
  const q = new URLSearchParams({
    name: `Reader (${cleanDevice(deviceName())})`.slice(0, 40),
    description: `Reader app on ${cleanDevice(deviceName())}: reads the notes of ${repo} and writes only Progress/${cleanDevice(deviceName())}.md and .reader/devices/.`,
    target_name: owner,
    expires_in: "none",
    contents: "write",
  });
  return `https://github.com/settings/personal-access-tokens/new?${q}`;
}
async function openExternal(url: string) {
  try {
    if ((window as any).__TAURI_INTERNALS__) {
      const { openUrl } = await import("@tauri-apps/plugin-opener");
      return await openUrl(url);
    }
  } catch {
    /* fall back to the WebView */
  }
  window.open(url, "_blank", "noopener");
}
// ---- settings shared by this user's devices through Drive's hidden app folder --------------------------------
// reader-shared.json in Reader's appDataFolder (not shown in Drive, not readable by other apps). Per section the
// newest change wins. A device that has never synced a section takes Drive's value instead of pushing its defaults,
// and an empty value (a forgotten repository) never spreads. Device name, local folders, storage limits, text
// size and pairing keys stay on each device.
const SHARED_FILE = "reader-shared.json";
const SECTIONS: Record<string, { get: () => unknown; set: (d: any) => void }> = {
  git: { get: () => vaultConf(), set: (d) => d?.repo && d?.token && setVaultConf({ repo: d.repo, branch: d.branch || "main", token: d.token }) },
  runner: { get: () => remoteConf(), set: (d) => d?.url && d?.token && localStorage.setItem("practice:remote", JSON.stringify({ url: d.url, token: d.token })) },
  listen: {
    get: () => ({ voice: cfg.voice, rate: cfg.rate }),
    set: (d) => {
      if (typeof d?.voice === "string") cfg.voice = d.voice;
      if (typeof d?.rate === "number") cfg.rate = d.rate;
      saveCfg();
    },
  },
  picks: { get: () => (Object.keys(chosen).length ? chosen : null), set: (d) => d && typeof d === "object" && ((chosen = { ...d }), saveChosen()) },
  shelves: { get: () => (userShelves().length ? userShelves() : null), set: (d) => Array.isArray(d) && setUserShelves(d) },
  bundles: { get: () => (userBundles().length ? userBundles() : null), set: (d) => Array.isArray(d) && setUserBundles(d) },
  edit: {
    get: () => ({ on: editOn(), open: openMode(), fresh: newMode() }),
    set: (d) => {
      if (typeof d?.on === "boolean") localStorage.setItem(EDIT_KEY, d.on ? "1" : "0");
      if (d?.open === "read" || d?.open === "edit") localStorage.setItem(OPEN_KEY, d.open);
      if (d?.fresh === "read" || d?.fresh === "edit") localStorage.setItem(NEW_KEY, d.fresh);
      paintEditChip();
    },
  },
  look: {
    get: () => {
      const l = noteLook();
      return { font: l.font, code: l.code, scheme: l.scheme };
    },
    set: (d) => d && setNoteLook({ font: d.font, code: d.code, scheme: d.scheme }),
  },
  skips: {
    get: () => skipSettings(),
    set: (d) => {
      if (!d || !Array.isArray(d.kinds)) return;
      setSkipSettings({ kinds: d.kinds, marks: d.marks !== false });
      refreshSkips();
    },
  },
};
const jsonOf = (k: string) => {
  try {
    return JSON.parse(localStorage.getItem(k) || "{}");
  } catch {
    return {};
  }
};
let sharedBusy = false;
async function syncShared(): Promise<string | null> {
  if (sharedBusy || !driveConnected() || !hasAppDataAccess()) return null;
  sharedBusy = true;
  try {
    const remote = JSON.parse((await appDataRead(SHARED_FILE)) || "null") as SharedFile | null;
    const local = Object.fromEntries(Object.entries(SECTIONS).map(([k, sec]) => [k, sec.get() ?? null]));
    const me = cleanDevice(deviceName());
    const r = mergeShared(remote, local, jsonOf("shared:fp"), jsonOf("shared:at"), Date.now(), me);
    const applied = Object.keys(r.apply);
    for (const k of applied) SECTIONS[k].set(r.apply[k]);
    localStorage.setItem("shared:fp", JSON.stringify(r.fp));
    localStorage.setItem("shared:at", JSON.stringify(r.at));
    if (r.push) await appDataWrite(SHARED_FILE, JSON.stringify(r.file));
    if (!applied.length) return null;
    const names: Record<string, string> = { git: "git", runner: "Mac runner", listen: "voice and speed", picks: "chapter voices", look: "note look", skips: "skipped parts", shelves: "Drive libraries", bundles: "book bundles", edit: "note editing" };
    const msg = `From your other devices: ${applied.map((a) => names[a] || a).join(", ")}.`;
    if (applied.includes("git")) void refreshLibrary(true).then((m) => (statusLine = `${msg} ${m}`)).catch(() => {}).finally(rerender);
    if (applied.includes("look")) applyNoteLook();
    statusLine = msg;
    rerender();
    return msg;
  } catch {
    return null; // offline or Drive not reachable: try again later
  } finally {
    sharedBusy = false;
  }
}

// ---- Test scores and drafts shared by this user's devices (src/testSync.ts) ------------------------------------
// reader-tests.json in the same hidden app folder. Each device writes only its own scores, so answers from the
// phone and the Mac add up; drafts: the newest edit wins.
const TESTS_FILE = "reader-tests.json";
let testsBusy = false;
async function syncTests(): Promise<void> {
  if (testsBusy || !driveConnected() || !hasAppDataAccess()) return;
  testsBusy = true;
  try {
    const remote = JSON.parse((await appDataRead(TESTS_FILE)) || "null") as TestsFile | null;
    const r = mergeTests(remote, getDeviceId(), cleanDevice(deviceName()), ownResults(), localDrafts(), Date.now());
    applyTestSync(r.others, r.drafts, r.changed);
    if (r.push) await appDataWrite(TESTS_FILE, JSON.stringify(r.file));
  } catch {
    /* offline or Drive not reachable: try again later */
  } finally {
    testsBusy = false;
  }
}

/** Save the repository + token and take the first sync (the ⚙ form and the Set up card both use it). */
async function connectVault(repo: string, branch: string, token: string) {
  repo = repo.trim().replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "");
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !token.trim()) return toast("Enter owner/repository and a token.");
  setVaultConf({ repo, branch: branch.trim() || "main", token: token.trim() });
  $("#study-sheet").hidden = true;
  statusLine = "Connecting to git and syncing notes…";
  renderHome();
  try {
    statusLine = await refreshLibrary(true);
    void syncShared(); // tell the other devices
  } catch (err: any) {
    const m = String(err?.message || err);
    statusLine = /401|403|404|Bad credentials|Not Found/i.test(m)
      ? `GitHub refused the token for ${repo}: check that the token has this repository and Contents access. (${m})`
      : m;
  }
  renderHome();
}

function setupCard(): string {
  if (!vaultConf()) {
    const g = suggestedRepo();
    if (!g) return "";
    return `<div class="su-card" role="region" aria-label="Connect your notes"><div class="pl-kicker">Set up</div>
      <div class="su-step su-git"><span>📓 <b>Connect your notes</b> from <code>${esc(g.repo)}</code>. Every push then reaches this device by itself: all notes, and your progress goes back to git for Obsidian.</span>
        ${
          driveConnected() && !hasAppDataAccess()
            ? `<div class="su-easy"><b>Easiest:</b> if git is set up on another device (your Mac), reconnect Drive once and it arrives by itself. <button class="open-btn" data-act="connect">Reconnect Drive</button></div><div class="su-or">or make a token here:</div>`
            : driveConnected() && hasAppDataAccess()
              ? `<div class="su-easy">Git from your other devices arrives through Drive by itself once one of them has it. Or make a token here:</div>`
              : ""
        }
        <ol class="su-list">
          <li>Make a token: <button class="open-btn ghost" data-act="git-token">Open GitHub</button><br><small>On GitHub choose <b>Only select repositories → ${esc(g.repo.split("/")[1])}</b>, check <b>Contents: Read and write</b>, then <b>Generate token</b> and copy it.</small></li>
          <li>Paste it here: <input class="st-input" id="su-token" type="password" placeholder="github_pat_…" autocomplete="off" aria-label="GitHub token"></li>
        </ol>
        <button class="open-btn" data-act="git-connect">Connect</button></div></div>`;
  }
  const steps: string[] = [];
  if (driveConnected() && hasReadAccess() && !hasAppDataAccess())
    steps.push(`<div class="su-step"><span>🔄 <b>Reconnect Google Drive once</b> so your devices share git and settings through Reader's hidden app folder in Drive.</span><button class="open-btn" data-act="connect">Reconnect</button></div>`);
  if (!driveConnected() || !hasReadAccess())
    steps.push(`<div class="su-step"><span>${icon("cloud")} <b>Connect Google Drive</b> for audio, PDFs and books${booksFolder() ? ` (${esc(booksFolder())})` : ""}.</span><button class="open-btn" data-act="connect">Connect</button></div>`);
  if (localStorage.getItem(SETUP_MOVE) === "1")
    steps.push(`<div class="su-step"><span>📚 Your books are in <b>${esc(vaultCfg?.sources?.legacyBooks || "ReaderAppData")}</b>. Move them to <b>${esc(booksFolder())}</b>? Drive moves them in place: nothing is deleted or uploaded again.</span><button class="open-btn" data-act="move-books">Move</button><button class="open-btn ghost" data-act="move-books-no">Not now</button></div>`);
  if (progStatus && /can only read/.test(progStatus))
    steps.push(`<div class="su-step"><span>📈 Progress stays on this device: the GitHub token can only read. Give it Contents: Read and write to share progress.</span></div>`);
  return steps.length ? `<div class="su-card" role="region" aria-label="Set up"><div class="pl-kicker">Set up</div>${steps.join("")}</div>` : "";
}
function progressLine(): string {
  if (!vaultConf()) return "Progress is kept on this device. Set up the vault repository (Settings) to share it.";
  if (!progressOn()) return "Progress is kept on this device. Turn on “Save progress to git” in Settings to share it with your other devices and Obsidian.";
  if (progStatus) return progStatus;
  const at = Number(localStorage.getItem(PROG_AT) || 0);
  const name = `${progressFolder()}/${cleanDevice(deviceName())}.md`;
  return at ? `Saved to ${name} ${new Date(at).toLocaleString()}${progDirty ? " · changes waiting" : ""}.` : `Will be saved to ${name}.`;
}
const noteByStem = new Map<string, Note>();
const pageByStem = new Map<string, Page>();

function parseLibrary(bytes: Uint8Array): Library {
  const raw = bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes;
  const l = JSON.parse(strFromU8(raw)) as Library;
  if (!l || !Array.isArray(l.chapters) || !Array.isArray(l.notes)) throw new Error("Not a study library file");
  return l;
}

/** Notes, pages and chapters from the synced vault (git) + its media index. */
function libraryFromVault(v: VaultData): Library {
  const cfgText = v.files[configPathIn(v.files)]?.text;
  const vc = JSON.parse(cfgText || "{}") as VaultConfig;
  vaultCfg = vc;
  setAreaNames(Object.fromEntries((vc.areas || []).map((a) => [a.folder, a.id])));
  setVaultBundles(v.files[".reader/bundles.json"]?.text);
  // Drive folders of books you add yourself ("library": true): listed in the Library, downloaded when opened
  setShelfFolders((vc?.sources?.drive || []).filter((s) => s.library).map((s) => ({ id: s.id, folder: s.folder, types: s.types })));
  mergeProgressFiles(v, vc);
  problems = vc.practice?.folder ? problemsFrom(v.files, vc.practice.folder) : [];
  drivers = {};
  for (const path of vc.practice?.runners || []) {
    const name = path.split("/").pop() as keyof Drivers;
    if (v.files[path]) drivers[name] = v.files[path].text;
  }
  const media = JSON.parse(v.files[vc.media?.index || ".reader/media.json"]?.text || "{}");
  const areaOf = (p: string) => vc.areas?.find((a) => p.startsWith(a.folder + "/"))?.id || "";
  const notes: Note[] = [];
  const pages: Page[] = [];
  for (const [path, f] of Object.entries(v.files)) {
    // every note, like Obsidian: notes outside the areas (Home.md, practice, Progress, tools) show under All
    const area = areaOf(path);
    if (!area && !path.endsWith(".md")) continue;
    if (path.split("/").some((d) => d.startsWith("."))) continue; // .reader/, .claude/: hidden, as in Obsidian
    const stem = path.split("/").pop()!.replace(/\.[^.]+$/, "");
    if (path.endsWith(".md"))
      notes.push({ path, area, title: f.text.match(/^# (.+)$/m)?.[1].trim() || stem, text: f.text, mtime: 0 });
    else if (path.endsWith(".html")) pages.push({ path, area, title: stem, html: f.text, sha: f.sha, big: f.big });
  }
  notes.sort((a, b) => a.path.localeCompare(b.path));
  pages.sort((a, b) => a.path.localeCompare(b.path));
  return {
    version: 2,
    built: Math.round(v.synced / 1000),
    chapters: Array.isArray(media.chapters) ? media.chapters : [],
    notes,
    pages,
  };
}

async function loadCachedLibrary(): Promise<boolean> {
  {
    // a vault copy from git, or one that came over Wi-Fi from a paired device
    const t0 = performance.now();
    const v = await loadVault();
    if (v && (vaultConf() || v.commit)) {
      const t1 = performance.now();
      const l = libraryFromVault(v);
      const t2 = performance.now();
      indexLibrary(l);
      (window as any).__timing = { readMs: Math.round(t1 - t0), buildMs: Math.round(t2 - t1), indexMs: Math.round(performance.now() - t2) };
      return true;
    }
  }
  const l = await get<Library>(LIB_KEY);
  if (l) indexLibrary(l);
  return !!l;
}

async function storeLibrary(l: Library, meta: unknown) {
  indexLibrary(l);
  await set(LIB_KEY, l);
  await set(LIB_META, meta);
}

let syncing: Promise<string> | null = null;
// Bring the library up to date: from git when a repository is set up, else from Drive.
export function refreshLibrary(force = false): Promise<string> {
  if (!syncing) syncing = doRefresh(force).finally(() => (syncing = null));
  return syncing;
}

async function doRefresh(force: boolean): Promise<string> {
  if (vaultConf()) {
    let r: Awaited<ReturnType<typeof syncVault>>;
    try {
      r = await syncVault((done, total) => {
      if (total > 3 && (done === 0 || done % 10 === 0 || done === total)) {
        statusLine = `Syncing notes from git… ${done}/${total}`;
        if (stack.includes("home")) renderHome();
      }
    });
    } catch (e: any) {
      // no internet (or GitHub down): try paired devices on the same Wi-Fi
      const offline = /fetch|network|did not answer|Failed|timed out|offline/i.test(String(e?.message || e)) ? await wifiFallback() : null;
      if (offline) return offline;
      throw e;
    }
    if (r.upToDate && lib && !force) return `Notes up to date (${r.data.commit.slice(0, 7)}).`;
    const l = libraryFromVault(r.data);
    indexLibrary(l);
    pushCatalog();
    void applySources().then(() => stack.includes("home") && renderHome());
    if (progressOn()) void saveProgress().then(() => stack.includes("home") && tab === "plan" && renderHome());
    return r.upToDate
      ? `Notes up to date (${r.data.commit.slice(0, 7)}).`
      : `Synced ${r.changed} file${r.changed === 1 ? "" : "s"} from git (${r.data.commit.slice(0, 7)})${r.removed ? `, ${r.removed} removed` : ""} · ${l.chapters.length} chapters, ${l.notes.length} notes.`;
  }
  if (!driveConnected())
    return lib ? "Drive not connected. Showing the saved library." : "Set up the vault repository (Settings) to load your notes.";
  if (!hasReadAccess())
    return "Reconnect Google Drive once (Settings) so Reader may read the Study library and audio.";
  const meta = await driveFindByName("library.json.gz");
  if (!meta) return "No vault repository set up and no Study Library/library.json.gz in Drive (Settings).";
  const old = await get<{ modifiedTime?: string }>(LIB_META);
  if (!force && lib && old?.modifiedTime === meta.modifiedTime) return "Library is up to date.";
  const blob = await driveDownload(meta.id);
  const l = parseLibrary(new Uint8Array(await blob.arrayBuffer()));
  await storeLibrary(l, meta);
  pushCatalog();
  return `Library updated (${l.chapters.length} chapters, ${l.notes.length} notes).`;
}

async function loadLibraryFile(f: File) {
  const l = parseLibrary(new Uint8Array(await f.arrayBuffer()));
  await storeLibrary(l, { modifiedTime: "file:" + f.name + ":" + f.lastModified });
  pushCatalog();
}

// ---------------------------------------------------------------------------
// Positions
// ---------------------------------------------------------------------------

function mergeNativePositions() {
  if (!isNative()) return;
  try {
    const nat = JSON.parse(N().studyPositions() || "{}") as Record<string, Pos>;
    for (const [id, p] of Object.entries(nat))
      if (!positions[id] || p.updated > positions[id].updated) positions[id] = { ...positions[id], ...p };
    savePos();
  } catch {
    /* ignore */
  }
}

function setPos(id: string, t: number, dur: number) {
  const p = positions[id] || { t: 0, dur, updated: 0 };
  p.t = t;
  p.dur = dur || p.dur;
  p.updated = Date.now();
  if (p.dur && t >= p.dur - 15) p.finished = p.finished || Date.now();
  positions[id] = p;
  if (downloads[id]) downloads[id].lastPlayed = Date.now();
  markProgress();
}

function progressOf(t: Track | null): number {
  if (!t) return 0;
  const p = positions[t.id];
  if (!p) return 0;
  if (p.finished) return 1;
  return Math.min(1, p.t / (p.dur || t.duration || 1));
}

// ---------------------------------------------------------------------------
// Player (native on Android, <audio> elsewhere)
// ---------------------------------------------------------------------------

interface NowPlaying {
  track: Track;
  chapter: Chapter;
  pos: number;
  dur: number;
  playing: boolean;
}
let now: NowPlaying | null = null;
let audio: HTMLAudioElement | null = null;
let blobUrl = "";
let lastSave = 0;

function markAt(t: Track, pos: number): number {
  let i = -1;
  for (let k = 0; k < t.marks.length; k++) if (t.marks[k].t <= pos + 0.5) i = k;
  return i;
}

/** "spoken · v2", "audiobook · normal speed", "exam focus". */
function trackLabel(t: Track): string {
  const v = variantOf(t);
  return `${typeOf(t)}${v ? " · " + v : ""}`;
}
function trackSubtitle(c: Chapter, t: Track): string {
  return `${c.title} · ${t.voice} · ${trackLabel(t)}`;
}
/** What the Android player keeps about a track. `set`: a per-subtopic file's set, in subtopic order. */
function nativeMeta(c: Chapter, t: Track) {
  return {
    id: t.id,
    title: c.title,
    subtitle: trackSubtitle(c, t),
    subject: c.subject,
    marks: t.marks,
    duration: t.duration,
    set: t.sid ? setOf(c.tracks, t).map((x) => x.id) : undefined,
  };
}

async function play(t: Track, c: Chapter, start?: number) {
  window.dispatchEvent(new CustomEvent("study-play")); // main.ts stops book audio / TTS
  st.current = c.key;
  st.track = t.id;
  chosen[c.key] = choiceOf(t);
  saveChosen();
  st.upNext = st.upNext.filter((k) => k !== c.key);
  saveSt();
  const p = positions[t.id];
  const from = start ?? (p && !p.finished ? p.t : 0);
  if (!downloads[t.id]) {
    toast("Downloading first…");
    await download(t, true);
  }
  downloads[t.id].lastPlayed = Date.now();
  saveDl();
  now = { track: t, chapter: c, pos: from, dur: t.duration, playing: true };
  if (isNative()) {
    // a per-subtopic file goes with its set, so the native player queues the next subtopics' files (gapless)
    const setMeta = t.sid ? setOf(c.tracks, t).filter((x) => x.id !== t.id).map((x) => nativeMeta(c, x)) : undefined;
    N().studyPlay(JSON.stringify({ ...nativeMeta(c, t), start: from, rate: cfg.rate, setMeta }));
  } else {
    const blob = await get<Blob>(BLOB + t.id);
    if (!blob) throw new Error("file missing");
    if (!audio) {
      audio = new Audio();
      audio.addEventListener("timeupdate", onAudioTick);
      audio.addEventListener("play", onAudioTick);
      audio.addEventListener("pause", onAudioTick);
      audio.addEventListener("ended", onAudioTick);
      setupWebMediaSession();
    }
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    blobUrl = URL.createObjectURL(blob.type ? blob : new Blob([blob], { type: t.mime }));
    audio.src = blobUrl;
    audio.playbackRate = cfg.rate;
    audio.currentTime = from;
    await audio.play().catch(() => (now!.playing = false));
  }
  pushCatalog();
  paintPlayer();
  void runRules();
}

function onAudioTick() {
  if (!audio || !now) return;
  now.pos = audio.currentTime;
  now.dur = audio.duration || now.track.duration;
  now.playing = !audio.paused && !audio.ended;
  tick();
}

// Android → native player state, every second and on changes.
window.addEventListener("study-state", (e) => {
  let d: any;
  try {
    d = JSON.parse((e as CustomEvent).detail);
  } catch {
    return;
  }
  const info = trackIndex.get(d.id);
  if (!info) return;
  if (!now || now.track.id !== d.id) now = { track: info.track, chapter: info.chapter, pos: 0, dur: 0, playing: false };
  now.pos = d.pos;
  now.dur = d.dur || info.track.duration;
  now.playing = !!d.playing;
  if (d.rate) cfg.rate = d.rate;
  if (st.track !== d.id) {
    st.track = d.id;
    st.current = info.chapter.key;
    saveSt();
  }
  tick();
});

let advancedFrom = "";
function tick() {
  if (!now) return;
  setPos(now.track.id, now.pos, now.dur);
  const ts = Date.now();
  if (ts - lastSave > 5000 || !now.playing) {
    lastSave = ts;
    savePos();
    saveDl();
  }
  // a per-subtopic file that played to its end: go on with the next subtopic's file
  if (!now.playing && now.track.sid && now.dur && now.pos >= now.dur - 1.5 && advancedFrom !== now.track.id) {
    const next = neighbour(now.chapter.tracks, now.track, 1);
    if (next) {
      advancedFrom = now.track.id;
      void play(next, now.chapter, 0).catch((e) => toast(String(e?.message || e)));
      return;
    }
  }
  if (positions[now.track.id]?.finished && !now.playing) void runRules();
  paintPlayer();
  followAudio();
  updateWebMetadata();
}

function cmd(c: "toggle" | "seek" | "skip" | "rate" | "stop", arg = 0) {
  if (!now) return;
  if (isNative()) {
    if (c === "seek") now.pos = arg;
    N().studyCommand(c, String(arg));
    return;
  }
  if (!audio) return;
  if (c === "toggle") audio.paused ? void audio.play() : audio.pause();
  else if (c === "seek") audio.currentTime = now.pos = arg;
  else if (c === "skip") audio.currentTime = Math.max(0, audio.currentTime + arg);
  else if (c === "rate") audio.playbackRate = arg;
  else if (c === "stop") {
    audio.pause();
    now = null;
    paintPlayer();
  }
}

function setupWebMediaSession() {
  if (!("mediaSession" in navigator)) return;
  const ms = navigator.mediaSession;
  const h = (a: MediaSessionAction, fn: () => void) => {
    try {
      ms.setActionHandler(a, fn);
    } catch {
      /* unsupported */
    }
  };
  h("play", () => cmd("toggle"));
  h("pause", () => cmd("toggle"));
  h("seekbackward", () => cmd("skip", -30));
  h("seekforward", () => cmd("skip", 30));
  h("previoustrack", () => jumpMark(-1));
  h("nexttrack", () => jumpMark(1));
}

let lastMetaMark = -2;
function updateWebMetadata() {
  if (isNative() || !now || !("mediaSession" in navigator) || typeof MediaMetadata === "undefined") return;
  const i = markAt(now.track, now.pos);
  if (i === lastMetaMark) return;
  lastMetaMark = i;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: i >= 0 ? now.track.marks[i].title : now.chapter.title,
      artist: `${now.track.voice} · ${now.track.kind}`,
      album: now.chapter.title,
    });
  } catch {
    /* ignore */
  }
}

function jumpMark(dir: number) {
  if (!now) return;
  const marks = now.track.marks;
  const i = markAt(now.track, now.pos);
  // "previous" within the first 3 s of a mark goes to the mark before it
  const target = dir < 0 && i >= 0 && now.pos - marks[i].t < 3 ? i - 1 : dir < 0 ? i : i + 1;
  // per-subtopic files: past the first or last mark, go to the previous or next subtopic's file
  if ((target < 0 || target >= marks.length) && now.track.sid) {
    const other = neighbour(now.chapter.tracks, now.track, target < 0 ? -1 : 1);
    if (other) {
      const at = target < 0 ? (other.marks.length ? other.marks[other.marks.length - 1].t : 0) : 0;
      void play(other, now.chapter, at).catch((e) => toast(String(e?.message || e)));
      return;
    }
  }
  if (target < 0) return cmd("seek", 0);
  if (target < marks.length) cmd("seek", marks[target].t);
}

// ---------------------------------------------------------------------------
// Android Auto catalog — what the car may browse (native keeps only the
// tracks that are on the phone).
// ---------------------------------------------------------------------------
function pushCatalog() {
  if (!isNative() || !lib) return;
  const chapters = [...lib.chapters]
    .sort((a, b) => a.order - b.order)
    .map((c) => ({
      key: c.key,
      title: c.title,
      subject: c.subject,
      tracks: c.tracks
        .filter((t) => downloads[t.id])
        .map((t) => nativeMeta(c, t)),
    }))
    .filter((c) => c.tracks.length);
  try {
    N().studySaveCatalog(JSON.stringify({ chapters, recent: st.track, rate: cfg.rate }));
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------------------
// Obsidian Markdown → HTML
// ---------------------------------------------------------------------------

const renderedNotes = new Map<string, string>();
const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim();

function obsidianToMarkdown(src: string): string {
  let s = src.replace(/^---\n[\s\S]*?\n---\n/, ""); // frontmatter
  // keep fenced code blocks as they are (also inside callouts: "> ```mermaid"), so %%{init}%%,
  // == and [[ ]] in diagrams and queries are not touched
  const fences: string[] = [];
  s = s.replace(/^((?:> ?)*)(```|~~~)[^\n]*\n[\s\S]*?^\1\2[ \t]*$/gm, (m) => {
    fences.push(m);
    return `\u0000F${fences.length - 1}\u0000`;
  });
  s = s.replace(/%%[\s\S]*?%%/g, ""); // comments
  s = s.replace(/==([^=\n]+)==/g, "<mark>$1</mark>");
  // embeds: images become a small label, notes become a link
  s = s.replace(/!\[\[([^\]]+)\]\]/g, (_m, inner: string) => {
    const target = inner.replace(/\\\|/g, "|").split("|")[0];
    return /\.(png|jpe?g|gif|svg|webp|pdf)$/i.test(target)
      ? `<span class="wl-embed">🖼 ${esc(target)}</span>`
      : `[[${inner}]]`;
  });
  s = s.replace(/\[\[([^\]]+)\]\]/g, (_m, inner: string) => {
    const [target, alias] = inner.replace(/\\\|/g, "|").split("|");
    const [file, heading] = target.split("#");
    const label = alias || (heading && !file ? heading : file + (heading ? " › " + heading : ""));
    // an escaped pipe keeps table cells intact
    return `<a class="wl" data-note="${esc(file.trim())}" data-h="${esc((heading || "").trim())}">${esc(label.trim())}</a>`;
  });
  s = s.replace(/\u0000F(\d+)\u0000/g, (_m, i) => fences[+i]);
  return s;
}

function renderNote(n: Note): string {
  const hit = renderedNotes.get(n.path);
  if (hit) return hit;
  const html = marked.parse(obsidianToMarkdown(n.text), { async: false, gfm: true }) as string;
  renderedNotes.set(n.path, html);
  return html;
}

// Callouts, heading ids and subtopic-ID anchors are added on the live DOM.
function decorate(root: HTMLElement, path: string) {
  for (const bq of root.querySelectorAll("blockquote")) {
    const first = bq.firstElementChild;
    const m = first?.textContent?.match(/^\[!(\w+)\][+-]?\s*(.*)/);
    if (!first || !m) continue;
    const box = document.createElement("div");
    box.className = `callout callout-${m[1].toLowerCase()}`;
    const title = document.createElement("div");
    title.className = "callout-title";
    title.textContent = m[2].split("\n")[0] || m[1];
    // the first paragraph may carry body lines after the title line
    const rest = first.innerHTML.replace(/^\[!\w+\][+-]?[^\n<]*(<br>|\n)?/, "");
    box.append(title);
    if (rest.trim()) {
      const p = document.createElement("p");
      p.innerHTML = rest;
      box.append(p);
    }
    for (const el of [...bq.children].slice(1)) box.append(el);
    bq.replaceWith(box);
  }
  for (const h of root.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6")) h.dataset.h = norm(h.textContent || "");
  for (const code of root.querySelectorAll("code")) {
    const t = code.textContent || "";
    if (!/^[a-z]+\d+-\d+$/.test(t)) continue;
    const block = code.closest("p,li,div");
    // a subtopic may carry its topic ID and an earlier one ("earlier `pol4-06`"): keep both, space-separated
    if (block?.textContent?.includes("🔖")) {
      const b = block as HTMLElement;
      b.dataset.sid = b.dataset.sid ? `${b.dataset.sid} ${t}` : t;
    }
  }
  prepareMermaid(root);
  for (const code of root.querySelectorAll<HTMLElement>("pre > code.language-dataview")) {
    const box = document.createElement("div");
    box.className = "dv";
    try {
      box.innerHTML = runQuery(code.textContent || "", lib?.notes || [], path, {
        link: (l) => {
          const stem = l.path.split("/").pop()!.replace(/\.md$/, "");
          return `<a class="wl" data-note="${esc(l.path)}" data-h="${esc(l.subpath || "")}">${esc(l.display || (l.subpath ? `${stem} › ${l.subpath}` : stem))}</a>`;
        },
        inline: (md) => marked.parseInline(obsidianToMarkdown(md), { async: false }) as string,
      }).html;
    } catch (e: any) {
      box.innerHTML = `<div class="dv-err">Dataview: ${esc(String(e?.message || e))}</div>`;
    }
    code.parentElement!.replaceWith(box);
  }
  // Markdown links between notes ([x](../a/b.md#Heading)) open in the app; web links open outside
  const dir = path.split("/").slice(0, -1);
  for (const a of root.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    const href = a.getAttribute("href")!;
    if (/^[a-z]+:/i.test(href)) {
      a.target = "_blank";
      a.rel = "noopener";
      continue;
    }
    const [file, hash] = href.split("#");
    if (!/\.md$/i.test(decodeURIComponent(file || ""))) continue;
    const parts = [...dir];
    for (const seg of decodeURIComponent(file).split("/")) {
      if (seg === "..") parts.pop();
      else if (seg && seg !== ".") parts.push(seg);
    }
    a.removeAttribute("href");
    a.classList.add("wl");
    a.dataset.note = parts.join("/");
    a.dataset.h = hash ? decodeURIComponent(hash).replace(/-/g, " ") : "";
  }
  void decorateCode(root); // syntax colours + Copy on code blocks
}

function findHeading(root: HTMLElement, heading: string): HTMLElement | null {
  const want = norm(heading);
  const hs = [...root.querySelectorAll<HTMLElement>("[data-h]")];
  const slug = (x: string) => x.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  return (
    hs.find((h) => h.dataset.h === want) ||
    hs.find((h) => h.dataset.h!.startsWith(want)) ||
    hs.find((h) => slug(h.dataset.h!) === slug(want)) || // GitHub-style anchors (#2-dsa--by-topic)
    null
  );
}

// The heading above a subtopic-ID line (so the whole subtopic is in view).
function findSubtopic(root: HTMLElement, sid: string): HTMLElement | null {
  const line = root.querySelector<HTMLElement>(`[data-sid~="${sid}"]`);
  if (!line) return null;
  let el: Element | null = line;
  while (el && !/^H[1-6]$/.test(el.tagName)) el = el.previousElementSibling;
  return (el as HTMLElement) || line;
}

// ---------------------------------------------------------------------------
// UI
// ---------------------------------------------------------------------------

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;
type View = "today" | "plan" | "chapters" | "notes" | "review" | "test" | "odds" | "downloads" | "practice";
let tab: View = "today";
// The app's sections (src/nav.ts). Each shows one or more views of the Study library, chosen with chips under the
// search box; the area chips (All, UPSC, FAANG) filter every view except Today.
type Section = "today" | "library" | "review";
let section: Section = "today";
const SECTION_VIEWS: Record<Section, { title: string; search: string; views: [View, string][] }> = {
  today: { title: "Today", search: "Search notes, chapters or an ID (pol4-02, C05)…", views: [["today", "Today"]] },
  library: { title: "Library", search: "Search everything, or an ID (pol4-02, C05)…", views: [["notes", "Library"]] },
  review: { title: "Review", search: "Search cards, questions and problems…", views: [["review", "Cards"], ["test", "Test"], ["odds", "Odds"], ["practice", "Practice"], ["plan", "Plan"]] },
};
const viewOf = (s: Section): View => {
  const v = localStorage.getItem(`study:view:${s}`) as View | null;
  return v && SECTION_VIEWS[s].views.some(([x]) => x === v) ? v : SECTION_VIEWS[s].views[0][0];
};
let notesFolder = "";
let area = localStorage.getItem("study:area") || ""; // "" = every area
const areaOfPath = (p: string) => lib?.notes.find((n) => n.path === p)?.area || "";
function areas(): { id: string; folder: string; home?: string; title: string }[] {
  if (!lib) return [];
  const ids = [...new Set(lib.notes.map((n) => n.area))].filter(Boolean);
  return ids.map((id) => {
    const folder = lib!.notes.find((n) => n.area === id)!.path.split("/")[0];
    const homes = lib!.notes.filter((n) => n.area === id && /(^|\/)(00 Start Here|dashboard)\.md$/.test(n.path));
    return { id, folder, title: id, home: homes.sort((a, b) => a.path.length - b.path.length)[0]?.path };
  });
}
let openChapterKey: string | null = null;
// Each chapter's own listening choice (kind, voice, version), kept on this device.
const CHOSEN = "study:chosen";
let chosen: Record<string, Choice> = (() => {
  try {
    return JSON.parse(localStorage.getItem(CHOSEN) || "{}");
  } catch {
    return {};
  }
})();
function saveChosen() {
  try {
    localStorage.setItem(CHOSEN, JSON.stringify(chosen));
  } catch {
    /* full: the choice lasts until the app closes */
  }
}
let noteOpen: Note | null = null;
let follow = true;
let statusLine = "";

const ICON = {
  back: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20z"/></svg>',
  gear: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M19.14 12.94a7.07 7.07 0 0 0 0-1.88l2.03-1.58a.5.5 0 0 0 .12-.64l-1.92-3.32a.5.5 0 0 0-.6-.22l-2.39.96a7 7 0 0 0-1.63-.94l-.36-2.54A.5.5 0 0 0 13.9 2h-3.8a.5.5 0 0 0-.49.42l-.36 2.54c-.59.24-1.13.56-1.63.94l-2.39-.96a.5.5 0 0 0-.6.22L2.71 8.48a.5.5 0 0 0 .12.64l2.03 1.58a7.07 7.07 0 0 0 0 1.88l-2.03 1.58a.5.5 0 0 0-.12.64l1.92 3.32c.13.22.39.3.6.22l2.39-.96c.5.38 1.04.7 1.63.94l.36 2.54c.05.24.25.42.49.42h3.8c.24 0 .45-.18.49-.42l.36-2.54c.59-.24 1.13-.56 1.63-.94l2.39.96c.22.08.47 0 .6-.22l1.92-3.32a.5.5 0 0 0-.12-.64l-2.03-1.58zM12 15.5A3.5 3.5 0 1 1 12 8.5a3.5 3.5 0 0 1 0 7z"/></svg>',
  play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>',
  back30: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 5V1L7 6l5 5V7a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8z"/><text x="12" y="16" font-size="6.5" text-anchor="middle" font-family="sans-serif">30</text></svg>',
  fwd30: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 5V1l5 5-5 5V7a6 6 0 1 0 6 6h2a8 8 0 1 1-8-8z"/><text x="12" y="16" font-size="6.5" text-anchor="middle" font-family="sans-serif">30</text></svg>',
  note: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zm-3-5V3.5L18.5 9H13z"/></svg>',
};

function fmt(s: number): string {
  if (!isFinite(s) || s < 0) s = 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
}
const mb = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`);

let toastTimer = 0;
function toast(msg: string) {
  const el = $("#study-toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.hidden = true), 3500);
}

// ---- screens ---------------------------------------------------------------
type Screen = "home" | "settings" | "chapter" | "note" | "page" | "review" | "quiz" | "problems" | "problem";
const SCREENS: Screen[] = ["home", "settings", "chapter", "note", "page", "review", "quiz", "problems", "problem"];
const stack: Screen[] = [];

function show(screen: Screen) {
  for (const s of SCREENS)
    $(`#study-${s}`).classList.toggle("open", s === screen);
  if (stack[stack.length - 1] !== screen) stack.push(screen);
  $("#study-player").classList.toggle("in-study", true);
  localStorage.setItem("study:open", "1");
}

export function studyIsOpen(): boolean {
  return stack.length > 0;
}

/** Open a section of the app (src/nav.ts): Today, Notes, Listen, Review or Settings. */
export async function openSection(s: Section | "settings") {
  if (s === "settings") {
    await openStudy(false);
    return openSettings();
  }
  if (s === "library" && section === "library") notesFolder = ""; // Library again: back to its top
  section = s;
  tab = viewOf(s);
  $<HTMLInputElement>("#study-q").value = "";
  await openStudy();
}
/** Hide every Study screen (the Library tab is showing). */
export function closeSections() {
  closeStudy();
}

export async function openStudy(home = true) {
  if (!lib) await loadCachedLibrary();
  mergeNativePositions();
  stack.length = 0;
  if (home) show("home");
  renderHome();
  void (async () => {
    try {
      statusLine = await refreshLibrary();
    } catch (e: any) {
      statusLine = e?.message || String(e);
    }
    statusLine = [statusLine, await runRules()].filter(Boolean).join(" ");
    renderHome();
  })();
}

function closeStudy() {
  if (progressOn()) void saveProgress();
  stack.length = 0;
  for (const s of SCREENS) $(`#study-${s}`).classList.remove("open");
  $("#study-player").classList.remove("in-study");
  localStorage.removeItem("study:open");
  const frame = $<HTMLIFrameElement>("#study-page-frame");
  frame.srcdoc = "";
}

// Hardware back / Esc. Returns true when Study handled it.
export function studyBack(): boolean {
  if (editing && stack[stack.length - 1] === "note") {
    // Back leaves the note (the text stays as a draft when it changed); the note opens in Edit again next time
    endEdit(false, false);
    return studyBack();
  }
  const viewer = document.querySelector(".mmd-viewer");
  if (viewer) {
    viewer.remove();
    return true;
  }
  const sheet = $("#study-sheet");
  if (sheet.hidden && fullOpen) {
    closeFull();
    return true;
  }
  if (!sheet.hidden) {
    sheet.hidden = true;
    return true;
  }
  if (stack.length <= 1) {
    // Library: back goes up one folder at a time before it leaves the section
    if (section === "library" && notesFolder) {
      notesFolder = notesFolder.includes("/") ? notesFolder.slice(0, notesFolder.lastIndexOf("/")) : "";
      renderHome();
      return true;
    }
    // a search: back clears it first
    const q = $<HTMLInputElement>("#study-q");
    if (q.value) {
      q.value = "";
      renderHome();
      return true;
    }
    return false; // a section's top: src/nav.ts decides (Today, then close the app)
  }
  stack.pop();
  const prev = stack[stack.length - 1];
  stack.pop();
  if (prev === "page") $<HTMLIFrameElement>("#study-page-frame").srcdoc = "";
  if (prev !== "problem") destroyEditor();
  show(prev);
  if (prev === "home") renderHome();
  if (prev === "chapter") renderChapter();
  return true;
}

let renderPending = false;
function rerender() {
  if (renderPending) return;
  renderPending = true;
  requestAnimationFrame(() => {
    renderPending = false;
    const top = stack[stack.length - 1];
    if (top === "home") renderHome();
    else if (top === "chapter") renderChapter();
  });
}

/** "42 of 115 MB · 37%" for a download in progress. */
function dlText(id: string): string {
  const f = inflight.get(id);
  if (!f) return "";
  const total = f.total || trackIndex.get(id)?.track.size || 0;
  const pct = total ? Math.min(100, Math.round((100 * f.done) / total)) : 0;
  return total ? `${(f.done / 1e6).toFixed(f.done < 1e7 ? 1 : 0)} of ${mb(total)} · ${pct}%` : `${mb(f.done)}`;
}
const dlPct = (id: string) => {
  const f = inflight.get(id);
  const total = f?.total || trackIndex.get(id)?.track.size || 0;
  return f && total ? Math.min(100, (100 * f.done) / total) : 0;
};
/** Where a downloaded file is, in words: "on this Mac", "on this phone". */
function hereName(): string {
  const k = deviceKind();
  return k === "mac" ? "on this Mac" : k === "android" ? "on this phone" : k === "ios" ? "on this iPad" : "on this device";
}
/** The download state of a track as a coloured chip: filling while it downloads, green when it is here. */
/** Downloads waiting on the Undo bar: shown as gone, deleted when the bar goes. */
const removing = new Set<string>();
function dlChip(id: string): string {
  if (downloads[id] && !removing.has(id)) return `<span class="dl-chip dl-done">✓ ${hereName()}</span>`;
  if (inflight.has(id)) return `<span class="dl-chip dl-live" data-dlchip="${id}" style="--p:${dlPct(id).toFixed(1)}%">⬇︎ <span data-dl="${id}">${dlText(id)}</span></span>`;
  return "";
}
function paintProgress(id: string) {
  const t = dlText(id);
  for (const el of document.querySelectorAll<HTMLElement>(`[data-dl="${id}"]`)) el.textContent = t;
  const p = `${dlPct(id).toFixed(1)}%`;
  for (const el of document.querySelectorAll<HTMLElement>(`[data-dlchip="${id}"]`)) el.style.setProperty("--p", p);
}

// ---- home ------------------------------------------------------------------
// ---- One sync indicator (docs/EDD.md → Sync indicator) ----------------------------------------------------------
// Every sync message (git notes, Drive library, Wi-Fi devices, shared settings) lands in statusLine. Instead of a line
// of text on every screen, the header shows one pill: Syncing (busy), Sync problem (red), Synced · time (green) or Not
// connected (grey). Tapping it opens Settings → Sync, which shows the full message.
const SYNC_ERR = /not accepted|fail|error|could not|couldn't|can't|cannot|denied|refused|unreachable|offline|timed? ?out|network|\b40[134]\b|bad credentials|not found|make a new one/i;
const SYNC_BUSY = /…|\.\.\.|\d+\s*\/\s*\d+\s*$|\d+%$/;
let syncOkAt = Number(localStorage.getItem("sync:okAt")) || 0;
let syncOkMsg = "";
export type SyncState = "off" | "busy" | "error" | "ok";
export function syncState(msg = statusLine): { state: SyncState; label: string } {
  const m = msg.trim();
  if (m && SYNC_ERR.test(m)) return { state: "error", label: "Sync problem" };
  if (m && SYNC_BUSY.test(m)) return { state: "busy", label: "Syncing" };
  if (!vaultConf() && !driveConnected() && !pairedDevices().length) return { state: "off", label: "Not connected" };
  if (m && m !== syncOkMsg) {
    syncOkMsg = m;
    syncOkAt = Date.now();
    try {
      localStorage.setItem("sync:okAt", String(syncOkAt));
    } catch {
      /* private mode */
    }
  }
  return { state: "ok", label: syncOkAt ? `Synced · ${agoShort(syncOkAt)}` : "Synced" };
}
function agoShort(at: number): string {
  const s = Math.max(0, (Date.now() - at) / 1000);
  return s < 60 ? "now" : s < 3600 ? `${Math.floor(s / 60)} min` : s < 86400 ? `${Math.floor(s / 3600)} h` : `${Math.floor(s / 86400)} d`;
}
function paintSync() {
  const pill = document.getElementById("study-sync");
  if (!pill) return;
  const { state, label } = syncState();
  pill.dataset.state = state;
  pill.querySelector("span")!.textContent = label;
  pill.title = statusLine || label;
  $("#study-status").textContent = statusLine;
}
setInterval(() => document.visibilityState === "visible" && paintSync(), 30_000);

function renderHome() {
  const sv = SECTION_VIEWS[section];
  $("#study-home-title").textContent = sv.title;
  $<HTMLInputElement>("#study-q").placeholder = sv.search;
  const tabsEl = $("#study-tabs");
  tabsEl.hidden = sv.views.length < 2;
  tabsEl.innerHTML = sv.views
    .map(([v, label]) => `<button class="chip ${v === tab ? "on" : ""}" data-view="${v}" role="tab" aria-selected="${v === tab}">${esc(v === "downloads" ? hereName().replace("on this", "On this") : label)}</button>`)
    .join("");
  $("#study-areas").hidden = section === "today" || section === "library"; // Library's folders already split UPSC and FAANG
  const body = $("#study-body");
  parkBooks();
  if (tab !== "today") body.classList.remove("has-setup"); // Today keeps it until it knows (no flash of a filled Resume while it loads)
  const q = $<HTMLInputElement>("#study-q").value.trim();
  paintSync();
  if (!lib) {
    body.innerHTML = `<div class="st-empty">
      <p>The Study library is built on the Mac by <code>build_library.py</code> and read from Google Drive.</p>
      <button class="open-btn" data-act="connect">${driveConnected() && !hasReadAccess() ? "Reconnect Google Drive" : "Connect Google Drive"}</button>
      <label class="open-btn ghost">Load library file…<input type="file" accept=".gz,.json" data-act="file" hidden></label>
    </div>`;
    return;
  }
  const as = areas();
  $("#study-areas").innerHTML = as.length > 1
    ? [`<button class="chip ${area ? "" : "on"}" data-area="">All</button>`, ...as.map((a) => `<button class="chip ${area === a.id ? "on" : ""}" data-area="${esc(a.id)}">${esc(a.title)}</button>`)].join("")
    : "";
  if (q && tab !== "test") return renderSearch(body, q); // Test: the search narrows the questions
  const hub = as.find((a) => a.id === area)?.home;
  const hubRow = hub && tab !== "downloads" && tab !== "today" && tab !== "test"
    ? `<button class="st-row st-hub" data-note="${esc(hub)}"><span class="st-row-main"><span class="st-row-title">🏠 ${esc(lib.notes.find((n) => n.path === hub)?.title || hub)}</span><span class="st-row-sub">${esc(area)} home note</span></span></button>`
    : "";
  if (tab === "today") renderToday(body);
  else if (tab === "practice") renderPractice(body);
  else if (tab === "chapters") renderChapters(body);
  else if (tab === "notes") renderNotesTree(body);
  else if (tab === "review") renderDecks(body);
  else if (tab === "test") renderTestHome(body);
  else if (tab === "odds") renderOdds(body);
  else if (tab === "plan") renderPlan(body);
  else renderDownloads(body);
  if (hubRow) body.insertAdjacentHTML("afterbegin", hubRow);
  // the Set up card lives on Today (renderToday) and in Settings → Sync, not in every section
  if (tab !== "notes") placeBooks(); // the books go back to the Books overlay when Library's top is not showing
}

// ---- Today: what to do next ---------------------------------------------------------------------------------
async function renderToday(body: HTMLElement) {
  const parts: string[] = [];
  // continue reading: the last book opened in the Library
  const books = (await listBooks().catch(() => [])).filter((b) => !b.evicted).sort((a, b) => (b.lastOpened || 0) - (a.lastOpened || 0));
  // another section was opened while the books loaded: writing Today now would wipe it (and the Books pane in it)
  if (tab !== "today" || !body.isConnected) return;
  const bk = books[0];
  // one primary action: the most recent of reading and listening comes first, with a Resume button
  const cur = st.track ? trackIndex.get(st.track) : undefined;
  const heardAt = cur ? positions[cur.track.id]?.updated || 0 : 0;
  const listenFirst = !!cur && (!bk || heardAt > (bk.lastOpened || 0));
  const resume = `<span class="td-go" aria-hidden="true">▶ Resume</span>`;
  const readCard = bk
    ? `<button class="td-card${listenFirst ? "" : " hero"}" data-act="open-book" data-book="${esc(bk.id)}">
      <span class="td-kicker">Continue reading</span><span class="td-title">${esc(bk.title)}</span>
      <span class="td-sub">${Math.round((bk.progress || 0) * 100)}% read${bk.author ? ` · ${esc(bk.author)}` : ""}</span>
      <span class="st-bar"><span style="width:${Math.round((bk.progress || 0) * 100)}%"></span></span>${listenFirst ? "" : resume}</button>`
    : "";
  // continue listening
  let listenCard = "";
  if (cur) {
    const p = positions[cur.track.id];
    const i = markAt(cur.track, p?.t || 0);
    listenCard = `<button class="td-card${listenFirst ? " hero" : ""}" data-play="${cur.track.id}">
      <span class="td-kicker">Continue listening</span><span class="td-title">${esc(cur.chapter.title)}</span>
      <span class="td-sub">${i >= 0 ? esc(cur.track.marks[i].title) + " · " : ""}${esc(cur.track.voice)} · ${fmt(p?.t || 0)} / ${fmt(cur.track.duration)}</span>
      <span class="st-bar"><span style="width:${Math.round(progressOf(cur.track) * 100)}%"></span></span>${listenFirst ? resume : ""}</button>`;
  }
  parts.push(...(listenFirst ? [listenCard, readCard] : [readCard, listenCard]).filter(Boolean));
  // today's plan: the next chapter of each section of the dated plan
  const dated = plans.find((p) => p.start != null && p.blockDays);
  if (dated) {
    const t = planToday(dated, itemDone, Date.now());
    const items = t.sections.filter((x) => x.next).slice(0, 4);
    if (items.length)
      parts.push(`<div class="td-group"><div class="td-head"><span>Today's plan</span><button class="linkish" data-section="review" data-view="plan">Full plan</button></div>${items.map((x) => itemButton(x.next!)).join("")}</div>`);
  }
  const odds = oddsTodayCard();
  if (odds) parts.push(odds);
  const rec = recentRows(3);
  if (rec) parts.push(`<div class="td-group"><div class="td-head"><span>Recent notes</span><button class="linkish" data-section="library">Library</button></div>${rec}</div>`);
  // cards due
  if (cards.length) {
    const d = dueCount(cards);
    parts.push(`<button class="td-card" data-section="review" data-view="review">
      <span class="td-kicker">Review</span><span class="td-title">${d.due ? `${d.due} card${d.due === 1 ? "" : "s"} due` : d.fresh ? `${d.fresh} new card${d.fresh === 1 ? "" : "s"} to learn` : "All caught up"}</span>
      <span class="td-sub">${d.due && d.fresh ? `${d.fresh} new · ` : ""}${cards.length} cards in all</span></button>`);
  }
  if (!parts.length) parts.push(`<p class="st-note">Open a book in Library, or a chapter in Listen, and it shows up here.</p>`);
  parkBooks();
  body.innerHTML = parts.join("");
  const su = setupCard();
  if (su) {
    body.insertAdjacentHTML("afterbegin", su);
    body.classList.add("has-setup"); // setting up is then the one primary action
  } else body.classList.remove("has-setup");
}

// ---- Practice: every problem, by folder -------------------------------------------------------------------------
function renderPractice(body: HTMLElement) {
  if (!problems.length) {
    body.innerHTML = `<p class="st-note">No practice problems in the vault (practice/problems).</p>`;
    return;
  }
  const by = new Map<string, Problem[]>();
  for (const p of problems) by.set(p.folder || "Other", [...(by.get(p.folder || "Other") || []), p]);
  body.innerHTML = [...by]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([f, ps]) => `<button class="st-row" data-practice-folder="${esc(f)}"><span class="st-row-main"><span class="st-row-title">${esc(f)}</span><span class="st-row-sub">${ps.length} problem${ps.length === 1 ? "" : "s"}</span></span><span class="st-chev" aria-hidden="true">›</span></button>`)
    .join("");
}

/** A track's set (per-subtopic files) with its length and how much of it is heard. */
function setInfo(c: Chapter, t: Track) {
  const files = setOf(c.tracks, t);
  const total = files.reduce((n, x) => n + (x.duration || 0), 0);
  const heard = files.reduce((n, x) => n + progressOf(x) * (x.duration || 0), 0);
  return { files, total, size: files.reduce((n, x) => n + (x.size || 0), 0), pct: total ? heard / total : 0 };
}
function chapterRow(c: Chapter): string {
  const t = pickTrack(c, cfg.voice, chosen[c.key]);
  const si = t ? setInfo(c, t) : null;
  const pct = Math.round((si && si.files.length > 1 ? si.pct : progressOf(t)) * 100);
  // the audio file, not listening progress (that is the % on the right)
  const dl = t ? dlChip(t.id) : "";
  const up = st.upNext.indexOf(c.key);
  return `<button class="st-row" data-chapter="${esc(c.key)}">
    <span class="st-row-main"><span class="st-row-title">${esc(c.title)}</span>
    <span class="st-row-sub">${t ? `${esc(t.voice)} · ${esc(trackLabel(t))} · ${fmt(si && si.files.length > 1 ? si.total : t.duration)}${si && si.files.length > 1 ? ` · ${si.files.length} files` : ""}` : "no audio"} ${dl}${up >= 0 ? ` · Up next #${up + 1}` : ""}</span>
    <span class="st-bar"><span style="width:${pct}%"></span></span></span>
    <span class="st-pct">${pct ? pct + "%" : ""}</span></button>`;
}

function renderChapters(body: HTMLElement) {
  const L = lib!;
  let html = "";
  const cur = st.track ? trackIndex.get(st.track) : undefined;
  if (cur && (!area || (cur.chapter.note ? areaOfPath(cur.chapter.note) === area : area === (vaultCfg?.areas?.find((a) => a.chapterTable)?.id || "")))) {
    const p = positions[cur.track.id];
    html += `<div class="st-continue">
      <div class="st-cont-label">Continue</div>
      <div class="st-cont-title">${esc(cur.chapter.title)}</div>
      <div class="st-row-sub">${esc(cur.track.voice)} · ${esc(cur.track.kind)} · ${fmt(p?.t || 0)} / ${fmt(cur.track.duration)}</div>
      <button class="open-btn" data-play="${cur.track.id}">${ICON.play} Play</button></div>`;
  }
  if (st.upNext.length) {
    html += `<h3 class="st-h">Up next</h3>`;
    for (const k of st.upNext) {
      const c = L.chapters.find((x) => x.key === k);
      if (c) html += chapterRow(c);
    }
  }
  const inArea = L.chapters.filter((c) => !area || (c.note ? areaOfPath(c.note) === area : area === (vaultCfg?.areas?.find((a) => a.chapterTable)?.id || "")));
  const subjects = [...new Set([...inArea].sort((a, b) => a.order - b.order).map((c) => c.subject))];
  for (const s of subjects) {
    html += `<h3 class="st-h">${esc(s)}</h3>`;
    for (const c of inArea.filter((x) => x.subject === s).sort((a, b) => a.order - b.order)) html += chapterRow(c);
  }
  if (!inArea.length) html += `<p class="st-note">No audio chapters in ${esc(area)} yet. See Notes.</p>`;
  body.innerHTML = html;
}

// ---- Recent notes (recognition over recall: the notes you opened last, at the top of Notes and on Today) ----------
const RECENT_KEY = "study:recentNotes";
const recentRaw: unknown = (() => {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]"); // not loadJSON: it returns objects, this is a list
  } catch {
    return [];
  }
})();
let recent: { path: string; at: number }[] = Array.isArray(recentRaw) ? recentRaw.filter((r) => r && typeof r.path === "string") : [];
function pushRecent(path: string) {
  recent = [{ path, at: Date.now() }, ...recent.filter((r) => r.path !== path)].slice(0, 12);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(recent));
  } catch {
    /* private mode */
  }
}
function recentRows(max: number): string {
  return recent
    .map((r) => ({ r, n: resolveNote(r.path) }))
    .filter((x) => x.n)
    .slice(0, max)
    .map(({ r, n }) => `<button class="st-row" data-note="${esc(n!.path)}"><span class="st-row-main"><span class="st-row-title">${esc(n!.title)}</span><span class="st-row-sub">${esc([n!.path.split("/").slice(-2, -1)[0] || "", `${agoShort(r.at)}${agoShort(r.at) === "now" ? "" : " ago"}`].filter(Boolean).join(" · "))}</span></span><span class="st-chev" aria-hidden="true">›</span></button>`)
    .join("");
}

// ---- Library: everything you study, as folders (DESIGN.md) --------------------------------------------------------
// Root: UPSC, FAANG, Books and the vault's other folders. Inside a folder: its chapter bundles first (the note, its
// audio, the book pages, interactive pages and Test, opened together), then subfolders, notes and pages.
// The study areas come from the vault's own .reader/config.json ("areas": id, title, folder), so any vault gets its
// own Study section: here UPSC and FAANG (folder faang-staff-engineer-prep, shown by its id).
const studyRoots = () => (vaultCfg?.areas || []).map((a) => a.folder).filter(Boolean);
const folderLabel = (f: string) => vaultCfg?.areas?.find((a) => a.folder === f)?.id || f;
/** The area that holds chapters with no note of their own (audio only): the one with the chapter table, else the first. */
const audioArea = () => (vaultCfg?.areas || []).find((a) => a.chapterTable)?.folder || studyRoots()[0] || "";
/** A chapter's folder in the vault: the folder of its note ("" when it has none). */
const chapterFolder = (c: Chapter) => (c.note ? c.note.split("/").slice(0, -1).join("/") : "");
/** The chapter whose note this is, when it is a chapter note. */
const chapterOfNote = (path: string) => lib?.chapters.find((c) => c.note === path) || null;

function bundleRow(c: Chapter): string {
  const t = pickTrack(c, cfg.voice, chosen[c.key]);
  const si = t ? setInfo(c, t) : null;
  const pct = Math.round((si && si.files.length > 1 ? si.pct : progressOf(t)) * 100);
  const voices = new Set(c.tracks.map((x) => x.voice)).size;
  const parts = [c.note ? "Note" : "", t ? `${voices} voice${voices === 1 ? "" : "s"} · ${fmt(si && si.files.length > 1 ? si.total : t.duration)}` : "", c.pages.length ? `${c.pages.length} page${c.pages.length === 1 ? "" : "s"}` : ""].filter(Boolean);
  const playing = !!now && now.chapter.key === c.key && now.playing;
  return `<div class="st-bundle">
    <button class="st-row" data-bundle="${esc(c.key)}"><span class="st-row-main"><span class="st-row-title">${icon("book")} ${esc(c.title)}</span>
      <span class="st-row-sub">${esc(parts.join(" · "))}${pct ? ` · ${pct}% heard` : ""}</span>
      ${t ? `<span class="st-bar"><span style="width:${pct}%"></span></span>` : ""}</span></button>
    ${t ? `<button class="icon-btn st-bundle-play" data-play="${esc(t.id)}" data-on="${playing}" aria-label="${playing ? "Pause" : "Listen to"} ${esc(c.title)}" title="${playing ? "Pause" : "Listen"}">${playing ? ICON.pause : ICON.play}</button>` : ""}
  </div>`;
}

function renderNotesTree(body: HTMLElement) {
  const L = lib!;
  const prefix = notesFolder ? notesFolder + "/" : "";
  const chapterNotes = new Set(L.chapters.map((c) => c.note).filter(Boolean) as string[]);
  const chapterPages = new Set(L.chapters.flatMap((c) => c.pages.map((p) => p.toLowerCase())));
  const folders = new Map<string, number>();
  const folderPages = new Map<string, number>();
  const files: Note[] = [];
  const pages: Page[] = [];
  for (const n of L.notes) {
    if (!n.path.startsWith(prefix)) continue;
    const rest = n.path.slice(prefix.length).split("/");
    if (rest.length > 1) folders.set(rest[0], (folders.get(rest[0]) || 0) + 1);
    else if (!chapterNotes.has(n.path)) files.push(n);
  }
  for (const p of L.pages) {
    if (!p.path.startsWith(prefix)) continue;
    const rest = p.path.slice(prefix.length).split("/");
    if (rest.length > 1) (folders.set(rest[0], folders.get(rest[0]) || 0), folderPages.set(rest[0], (folderPages.get(rest[0]) || 0) + 1));
    else if (!chapterPages.has(p.path.toLowerCase()) && !chapterPages.has(p.path.split("/").pop()!.toLowerCase())) pages.push(p);
  }
  const bundles = L.chapters
    .filter((c) => (notesFolder ? chapterFolder(c) === notesFolder : false) || (!!notesFolder && notesFolder === audioArea() && !c.note))
    .sort((a, b) => a.order - b.order);
  const crumbs = ["Library", ...(notesFolder ? notesFolder.split("/") : [])];
  let html = "";
  if (crumbs.length > 1)
    html += `<nav class="st-crumbs" aria-label="Folder">${crumbs.map((c, i) => `<button data-folder="${esc(crumbs.slice(1, i + 1).join("/"))}">${esc(i ? folderLabel(c) : c)}</button>`).join("<span aria-hidden=\"true\">›</span>")}</nav>`;
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const folderRow = (f: string, n: number, sub?: string) => {
    const path = prefix + f;
    const nCh = L.chapters.filter((c) => chapterFolder(c) === path || chapterFolder(c).startsWith(path + "/")).length;
    const np = folderPages.get(f) || 0;
    const auto = [nCh ? plural(nCh, "chapter") : "", n ? plural(n, "note") : "", np ? plural(np, "page") : ""].filter(Boolean).join(" · ") || "empty";
    return `<button class="st-row" data-folder="${esc(path)}"><span class="st-row-main"><span class="st-row-title">${icon("folder")} ${esc(folderLabel(f))}</span><span class="st-row-sub">${sub || auto}</span></span><span class="st-chev" aria-hidden="true">›</span></button>`;
  };
  if (!notesFolder) {
    const rec = recentRows(4);
    if (rec) html += `<h3 class="st-h">Recent</h3>${rec}`;
    if (studyRoots().some((f) => folders.has(f))) html += `<h3 class="st-h">Study</h3>`;
    for (const f of studyRoots()) if (folders.has(f)) html += folderRow(f, folders.get(f)!);
    // the books themselves, on this screen (main.ts draws them into #books-pane, moved here below)
    const bv = (() => {
      try {
        return localStorage.getItem("books:view") === "list" ? "list" : "grid";
      } catch {
        return "grid";
      }
    })();
    html += `<div class="st-h bk-head"><span>Books</span><span class="bk-tools">
      <span class="bk-view" role="group" aria-label="Show books as"><button class="chip ${bv === "grid" ? "on" : ""}" data-bview="grid" aria-pressed="${bv === "grid"}">Grid</button><button class="chip ${bv === "list" ? "on" : ""}" data-bview="list" aria-pressed="${bv === "list"}">List</button></span><button class="chip bk-add" data-books-add aria-haspopup="menu" aria-expanded="false" aria-controls="add-menu">＋ Add</button></span></div><div id="books-slot"></div>`;
    const more = [...folders].filter(([f]) => !studyRoots().includes(f)).sort((a, b) => a[0].localeCompare(b[0]));
    if (more.length || files.length) html += `<h3 class="st-h">More</h3>`;
    for (const [f, n] of more) html += folderRow(f, n);
  } else {
    if (bundles.length) html += `<h3 class="st-h">Chapters</h3>${bundles.map(bundleRow).join("")}`;
    const fl = [...folders].sort((a, b) => a[0].localeCompare(b[0]));
    if (fl.length && bundles.length) html += `<h3 class="st-h">Folders</h3>`;
    for (const [f, n] of fl) html += folderRow(f, n);
    if ((files.length || pages.length) && (bundles.length || fl.length)) html += `<h3 class="st-h">Notes and pages</h3>`;
  }
  for (const n of files.sort((a, b) => a.path.localeCompare(b.path)))
    html += `<button class="st-row" data-note="${esc(n.path)}"><span class="st-row-main"><span class="st-row-title">${esc(n.title)}</span><span class="st-row-sub">${esc(n.path.split("/").pop()!)}</span></span></button>`;
  for (const p of pages.sort((a, b) => a.path.localeCompare(b.path)))
    html += `<button class="st-row" data-page="${esc(p.path)}"><span class="st-row-main"><span class="st-row-title">${icon("page")} ${esc(p.title)}</span><span class="st-row-sub">interactive page</span></span></button>`;
  if (!html) html = `<p class="st-note">This folder is empty.</p>`;
  if (notesFolder && notesFolder !== audioArea() && canEdit())
    html += `<div id="nn-slot"><button class="open-btn ghost nn-btn" data-act="new-note">＋ New note</button></div>`;
  body.innerHTML = html;
  placeBooks();
}

/** Put the books (#books-pane) on Library's main screen when it is showing, else back in the Books overlay. */
let booksPane: HTMLElement | null = null;
/** Take the books out of Library's main screen before it is drawn again (innerHTML would throw them away). */
function parkBooks() {
  booksPane ||= document.getElementById("books-pane");
  if (booksPane && booksPane.closest("#study-body")) document.getElementById("library")?.appendChild(booksPane);
}
function placeBooks() {
  const pane = (booksPane ||= document.getElementById("books-pane"));
  const slot = document.getElementById("books-slot");
  if (!pane) return;
  if (slot && slot.isConnected) {
    if (pane.parentElement !== slot) slot.appendChild(pane);
    window.dispatchEvent(new CustomEvent("reader-books-shown"));
  } else if (!pane.closest("#library")) document.getElementById("library")?.appendChild(pane);
}

/** Open a chapter bundle: its note with the Listen bar on top, or the chapter page when it has no note. */
function openBundle(key: string) {
  const c = lib?.chapters.find((x) => x.key === key);
  if (!c) return;
  if (c.note && resolveNote(c.note)) openNote(c.note, { heading: c.heading || undefined });
  else openChapter(key);
}

/** The Listen bar on a chapter note: play or resume, the voice and length, and the chapter's other parts. */
function paintBundleBar(path: string) {
  const bar = $("#study-note-bundle");
  const c = chapterOfNote(path);
  const t = c ? pickTrack(c, cfg.voice, chosen[c.key]) : null;
  if (!c || (!t && !c.pages.length)) {
    bar.hidden = true;
    bar.innerHTML = "";
    return;
  }
  bar.hidden = false;
  const p = t ? positions[t.id] : undefined;
  const playing = !!now && now.chapter.key === c.key;
  const resume = p && !p.finished && p.t > 5;
  bar.innerHTML = `
    ${t ? `<button class="open-btn nb-play" data-play="${esc(t.id)}">${playing && now!.playing ? ICON.pause : ICON.play} ${playing ? (now!.playing ? "Playing" : "Continue") : resume ? `Resume ${fmt(p!.t)}` : "Listen"}</button>
    <span class="nb-meta">${esc(t.voice)} · ${esc(trackLabel(t))} · ${fmt(setInfo(c, t)?.total || t.duration)}</span>
    <button class="chip" data-chapter="${esc(c.key)}">Voices and parts</button>` : ""}
    ${c.pages.map((pg) => `<button class="chip" data-page="${esc(pg)}">${icon("page")} ${esc(pg.split("/").pop()!.replace(/\.html$/, "").replace(/^.*? Ch \d+ /, ""))}</button>`).join("")}`;
}

function renderDownloads(body: HTMLElement) {
  body.innerHTML = downloadsHtml();
}
/** The audio files on this device, with Remove (Settings → Storage). */
function downloadsHtml(): string {
  const ids = Object.keys(downloads).filter((id) => !removing.has(id));
  const total = ids.reduce((n, id) => n + (downloads[id]?.size || 0), 0);
  let html = `<p class="st-note">${mb(total)} of ${mb(cfg.capMB * 1e6)} used · ${ids.length} file(s).
    Kept: the current chapter and the next ${cfg.keepAhead}, in your voice (${esc(cfg.voice || "any")}). Finished or untouched files go after ${cfg.evictDays} days; ones you downloaded yourself stay until finished.</p>
    <button class="open-btn" data-act="rules">Apply rules now</button>`;
  for (const [id, f] of inflight) {
    const info = trackIndex.get(id);
    void f;
    html += `<div class="st-dlrow"><span>${esc(info?.chapter.title || id)} · ${esc(info?.track.voice || "")}</span>${dlChip(id)}</div>`;
  }
  for (const id of ids.sort((a, b) => downloads[b].lastPlayed - downloads[a].lastPlayed)) {
    const info = trackIndex.get(id);
    const d = downloads[id];
    html += `<div class="st-dlrow"><span>${esc(info?.chapter.title || "(not in library)")}<br><small>${esc(info ? `${info.track.voice} · ${info.track.kind}${info.track.version ? " " + info.track.version : ""}` : id)} · ${mb(d.size)}${d.manual ? " · kept by you" : ""} · ${Math.round(progressOf(info?.track || null) * 100)}%</small></span>
      <button class="chip" data-rm="${id}">Remove</button></div>`;
  }
  return html;
}

// ---- flashcards -------------------------------------------------------------
const DECK_NAME = (d: string) => (d === "default" ? "General" : d.toUpperCase().replace("ANTHROPOLOGY", "Anthropology"));
function cardsInArea(): Card[] {
  return area ? cards.filter((c) => areaOfPath(c.note) === area) : cards;
}
function dueCount(cs: Card[]) {
  const now = Date.now();
  let due = 0,
    fresh = 0;
  for (const c of cs) {
    const s = schedOf(c);
    if (!s) fresh++;
    else if (s.due <= now) due++;
  }
  return { due, fresh };
}
function renderDecks(body: HTMLElement) {
  const cs = cardsInArea();
  const decks = [...new Set(cs.map((c) => c.deck))].sort();
  const all = dueCount(cs);
  let html = `<p class="st-note">${cs.length} cards from your notes (question::answer lines in notes tagged flashcards). Reviews are kept on this device; notes are never changed.</p>`;
  html += `<button class="open-btn" data-review="*" ${all.due + all.fresh ? "" : "disabled"}>Review all · ${all.due} due · ${all.fresh} new</button>`;
  for (const d of decks) {
    const dc = cs.filter((c) => c.deck === d);
    const k = dueCount(dc);
    const notes = new Set(dc.map((c) => c.note)).size;
    html += `<button class="st-row" data-review="${esc(d)}"><span class="st-row-main"><span class="st-row-title">${esc(DECK_NAME(d))}</span><span class="st-row-sub">${dc.length} card${dc.length === 1 ? "" : "s"} · ${notes} note${notes === 1 ? "" : "s"}</span></span><span class="st-pct">${k.due ? `<b>${k.due}</b> due` : ""}${k.fresh ? ` ${k.fresh} new` : ""}</span></button>`;
  }
  body.innerHTML = html;
}

// ---- plan ------------------------------------------------------------------------
const openBlocks = new Set<string>(); // "<plan index>:<block index>" shown with their items
const fmtDay = (t: number, opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" }) => new Date(t).toLocaleDateString("en-GB", opts);
const bar = (done: number, total: number) =>
  `<span class="pl-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${done}"><i style="width:${total ? Math.round((100 * done) / total) : 0}%"></i></span>`;
function plansInArea(): StudyPlan[] {
  const folder = areas().find((a) => a.id === area)?.folder;
  return area && folder ? plans.filter((p) => p.path.startsWith(folder + "/")) : plans;
}
function itemButton(it: PlanItem): string {
  const done = itemDone(it);
  return `<button class="pl-item ${done ? "done" : ""}" data-tick="${it.key}" aria-pressed="${done}"${it.checked ? ' title="Ticked in the note"' : ""}>
    <span class="pl-box" aria-hidden="true">${done ? "✓" : ""}</span><span class="pl-text">${esc(it.text)}${it.checked ? ' <small>· in note</small>' : ""}</span></button>`;
}
function blockHtml(pi: number, bi: number): string {
  const pl = plansInArea()[pi];
  const b = pl.blocks[bi];
  const id = `${pi}:${bi}`;
  const items = b.sections.flatMap((x) => x.items);
  const done = items.filter(itemDone).length;
  const dates = b.start != null ? ` · ${fmtDay(b.start)} – ${fmtDay(b.end!)}` : "";
  const isOpen = openBlocks.has(id);
  let h = `<button class="st-row pl-block" data-plan-block="${id}" aria-expanded="${isOpen}"><span class="st-row-main"><span class="st-row-title">${esc(b.title || pl.title)}</span><span class="st-row-sub">${esc(b.sections.map((x) => x.title).filter(Boolean).join(" · ") || pl.title)}${dates}</span>${bar(done, items.length)}</span><span class="st-pct">${done}/${items.length}</span></button>`;
  if (isOpen)
    h += `<div class="pl-items">${b.sections.map((x) => `${x.title ? `<div class="pl-sec">${esc(x.title)}${x.sub ? `<small>${esc(x.sub)}</small>` : ""}</div>` : ""}${x.items.map(itemButton).join("")}`).join("")}</div>`;
  return h;
}
function renderPlan(body: HTMLElement) {
  const ps = plansInArea();
  if (!ps.length) {
    body.innerHTML = `<p class="st-note">No plan notes${area ? ` in ${esc(area)}` : ""}. List them under <code>plan.notes</code> in <code>.reader/config.json</code>: a note with <code>## Month N</code> headings and <code>- [ ]</code> lines.</p>`;
    return;
  }
  const now = Date.now();
  const todayT = dayStart(now);
  let h = "";
  const dated = ps.find((p) => p.start != null && p.blockDays);
  if (dated) {
    const di = ps.indexOf(dated);
    const t = planToday(dated, itemDone, now);
    const all = planCounts(dated, itemDone);
    const months = dated.blocks.filter((b) => b.month).length;
    const head = t.block
      ? `Month ${t.block.month} of ${months} · ${fmtDay(t.block.start!)} – ${fmtDay(t.block.end!)}`
      : t.notStarted
        ? `Starts ${fmtDay(dated.start!, { weekday: "short", day: "numeric", month: "short" })}`
        : "Plan finished";
    const sub = t.block ? `Day ${t.dayOfBlock} of ${dated.blockDays} · ${t.daysLeft} day${t.daysLeft === 1 ? "" : "s"} left in this block` : t.notStarted ? "Month 1 preview below" : "Every block's dates have passed";
    h += `<div class="pl-head"><div class="pl-kicker">Today · ${fmtDay(now, { weekday: "long", day: "numeric", month: "long" })}</div>
      <div class="pl-title">${esc(head)}</div><div class="pl-sub">${esc(sub)}</div>
      ${bar(all.done, all.total)}<div class="pl-sub">${all.done} of ${all.total} chapters · <button class="linkish" data-note="${esc(dated.path)}">open ${esc(dated.title)}</button></div></div>`;
    const hToday = holidays.filter((x) => dayStart(x.date) === todayT);
    const soon = holidays.filter((x) => dayStart(x.date) > todayT && dayStart(x.date) <= todayT + 14 * 86400000);
    if (hToday.length || soon.length)
      h += `<p class="pl-hol">${hToday.length ? `🎉 Today: <b>${esc(hToday.map((x) => x.name).join(", "))}</b>` : ""}${hToday.length && soon.length ? " · " : ""}${soon.length ? `Next: ${soon.map((x) => `${esc(x.name)} (${fmtDay(dayStart(x.date), { weekday: "short", day: "numeric", month: "short" })})`).join(", ")}` : ""}</p>`;
    if (t.sections.length) {
      h += `<h3 class="pl-h">${t.block ? "Today's reading" : "First block"}</h3>`;
      for (const x of t.sections) {
        const pace = x.pagesPerDay ? `${x.pagesPerDay} pages a day to finish by ${fmtDay(x.block.end!)}` : x.next ? "" : "Done";
        h += `<div class="pl-card"><div class="pl-card-title">${esc(x.section.title)}</div>${x.section.sub ? `<div class="pl-sub">${esc(x.section.sub)}</div>` : ""}
          ${x.next ? `<div class="pl-next">Next</div>${itemButton(x.next)}` : `<p class="pl-sub">✓ Every chapter done.</p>`}
          ${bar(x.done, x.total)}<div class="pl-sub">${x.done} of ${x.total} chapters${pace ? ` · ${esc(pace)}` : ""}${x.behindPages && t.block ? ` · <span class="pl-behind">${x.behindPages} pages behind</span>` : ""}</div></div>`;
      }
    }
    if (t.catchUp.length) {
      h += `<h3 class="pl-h">Catch up</h3>`;
      for (const c of t.catchUp) h += blockHtml(di, dated.blocks.indexOf(c.block));
    }
    h += `<h3 class="pl-h">All blocks</h3>`;
    dated.blocks.forEach((_, bi) => (h += blockHtml(di, bi)));
  }
  ps.forEach((pl, pi) => {
    if (pl === dated) return;
    const c = planCounts(pl, itemDone);
    h += `<h3 class="pl-h">${esc(pl.title)} <small>${c.done}/${c.total} · <button class="linkish" data-note="${esc(pl.path)}">open note</button></small></h3>`;
    pl.blocks.forEach((_, bi) => (h += blockHtml(pi, bi)));
  });
  h += `<p class="st-note pl-save">${esc(progressLine())}${progressOn() ? ` <button class="linkish" data-act="progress-save">Save now</button>` : ""}</p>`;
  body.innerHTML = h;
}

function toggleTick(key: string) {
  const x = planItems.get(key);
  if (!x) return;
  if (x.item.checked) return toast("Ticked in the note itself. Untick it in Obsidian.");
  setTick(key, !itemDone(x.item));
  markProgress(2 * 60000); // a burst of ticks becomes one commit
  redrawKeepingFocus(`[data-tick="${key}"]`);
}

/**
 * Redraw the home screen and put the focus back (keyboard, TV remote) on the focusable element at the same
 * position: the same item in a list, the new "Next" item in a card, the same block row. `sel` is the
 * fallback. innerHTML redraws would otherwise drop the focus to <body>.
 */
function redrawKeepingFocus(sel: string) {
  const body = $("#study-body");
  const all = () => [...body.querySelectorAll<HTMLElement>("button, [href], input")];
  const active = document.activeElement as HTMLElement | null;
  const idx = active && body.contains(active) ? all().indexOf(active) : all().findIndex((e) => e.matches(sel));
  renderHome();
  (all()[idx] || body.querySelector<HTMLElement>(sel))?.focus();
}

// ---- practice screens -------------------------------------------------------------
function problemRow(p: Problem): string {
  const d = DIFF_CLASS(p.difficulty);
  const langs = [...new Set([...Object.keys(p.code), ...p.solutions.map((s) => s.lang)])].map((l) => LANG_NAME[l as keyof typeof LANG_NAME] || l);
  const sub = [p.kind === "tests" ? `${p.tests.length + p.largeCount} tests` : p.kind, p.solutions.length ? `${p.solutions.length} solution${p.solutions.length === 1 ? "" : "s"}` : "", Object.keys(p.code).length ? "your code" : "", langs.join(" · ")]
    .filter(Boolean).join(" · ");
  return `<button class="st-row" data-problem="${esc(p.id)}"><span class="st-row-main"><span class="st-row-title">${icon("code")} ${esc(p.title)}</span><span class="st-row-sub">${esc(sub)}</span></span>${d ? `<span class="pr-diff ${d}">${esc(p.difficulty)}</span>` : ""}</button>`;
}
function openProblems(title: string, items: Problem[]) {
  $("#study-problems-title").textContent = `Practice · ${title}`;
  $("#study-problems-body").innerHTML =
    `<p class="st-note">${items.length} problem${items.length === 1 ? "" : "s"} from the practice app (practice/problems in the vault).</p>` + items.map(problemRow).join("");
  show("problems");
}
function codeBlock(code: string, lang: string): string {
  return `<pre class="pr-code"><code class="language-${esc(lang)}">${esc(code)}</code></pre>`;
}
function openProblem(id: string) {
  const p = problems.find((x) => x.id === id);
  if (!p) return toast("Problem not in the library");
  problemOpen = p;
  $("#study-problem-title").textContent = p.title;
  const body = $("#study-problem-body");
  const d = DIFF_CLASS(p.difficulty);
  let h = `<div class="pr-head">${d ? `<span class="pr-diff ${d}">${esc(p.difficulty)}</span>` : ""}${p.tags.map((t) => `<span class="pr-tag">${esc(t)}</span>`).join("")}</div>`;
  if (p.fn) h += `<p class="pr-sig"><code>${esc(signatureText(p.fn))}</code>${p.compare !== "exact" ? ` <small>· any order (${esc(p.compare)})</small>` : ""}</p>`;
  h += `<div class="pr-statement">${p.notes ? renderNote({ path: p.dir + "/README.md", area: "FAANG", title: p.title, text: p.notes, mtime: 0 }) : `<p class="st-note">No statement written.</p>`}</div>`;
  if (p.tests.length) {
    const ex = p.tests.slice(0, Math.max(1, p.examples || 3));
    const names = p.fn?.params?.map((x) => x.name) || [];
    h += `<h3>Examples</h3><div class="pr-tests">${ex
      .map((t, i) => `<div class="pr-case"><div class="pr-case-n">${i + 1}${t.note ? ` · ${esc(t.note)}` : ""}</div>${t.args.map((a, k) => `<div><b>${esc(names[k] || `arg ${k + 1}`)}</b> = <code>${esc(showValue(a))}</code></div>`).join("")}<div><b>→</b> <code>${esc(showValue(t.expected))}</code></div></div>`)
      .join("")}</div>`;
    const more = p.tests.length - ex.length;
    h += `<p class="st-note">${more > 0 ? `${more} more test case${more === 1 ? "" : "s"}. ` : ""}${p.largeCount ? `${p.largeCount} large speed test${p.largeCount === 1 ? "" : "s"} run on the Mac only.` : ""}</p>`;
  }
  if (p.fn && p.tests.length) h += `<h3 id="pr-run-h">Run your code</h3><div id="pr-run"></div>`;
  for (const [lang, code] of Object.entries(p.code)) h += `<h3>Your code in git · ${esc(LANG_NAME[lang as keyof typeof LANG_NAME] || lang)}</h3>${codeBlock(code!, lang)}`;
  if (p.solutions.length) {
    h += `<h3>Solutions</h3>`;
    for (const s of p.solutions)
      h += `<details class="pr-sol"><summary><b>${esc(s.name)}</b> · ${esc(LANG_NAME[s.lang] || s.lang)}${s.reference ? " · reference" : ""}</summary>${s.notes ? `<p class="st-note">${esc(s.notes)}</p>` : ""}${codeBlock(s.code, s.lang)}</details>`;
  }
  const note = [...problemsNote].find(([, ps]) => ps.includes(p))?.[0];
  if (note) h += `<p class="st-note">Topic note: <button class="linkish" data-note="${esc(note)}">${esc(lib?.notes.find((n) => n.path === note)?.title || note)}</button></p>`;
  body.innerHTML = h;
  decorate(body, p.dir + "/README.md");
  show("problem");
  body.scrollTop = 0;
  if (p.fn && p.tests.length) {
    void paintRunner(p);
    if (runLang === "python") warmPython().catch(() => {}); // start Python while the statement is read
  }
}

async function paintRunner(p: Problem) {
  const box = document.getElementById("pr-run");
  if (!box) return;
  const remote = remoteConf();
  const chips = RUN_LANGS.map((l) => {
    const local = (LOCAL_LANGS as string[]).includes(l);
    const where = local ? "on this device" : remote ? "on the Mac" : "needs the Mac runner (Settings)";
    return `<button class="chip ${l === runLang ? "on" : ""}" data-runlang="${l}" title="${esc(where)}">${esc(LANG_NAME[l])}${local ? "" : " · Mac"}</button>`;
  }).join("");
  box.innerHTML = `<div class="chip-row st-wrap">${chips}</div>
    <div id="pr-editor" class="pr-editor"></div>
    <div class="st-actions">
      <button class="open-btn" data-act="run-code">Run ${p.tests.length} test${p.tests.length === 1 ? "" : "s"}</button>
      <button class="open-btn ghost" data-act="code-reset" title="Your code from git, else the starter">Reset</button>
      ${p.solutions.some((s) => s.lang === runLang) ? `<button class="open-btn ghost" data-act="code-solution">Load a solution</button>` : ""}
    </div>
    <p class="st-note" id="pr-run-where">${(LOCAL_LANGS as string[]).includes(runLang) ? `Runs offline on this device. Time limit ${runLimit() / 1000} s.${runLang === "python" ? " Python takes a few seconds to start the first time." : ""}` : remote ? "Runs on the Mac runner over Wi-Fi." : "Java and Rust run on the Mac: set up the Mac runner in Settings."}${p.largeCount ? ` The ${p.largeCount} large speed test${p.largeCount === 1 ? "" : "s"} run only on the Mac.` : ""}</p>
    <div id="pr-results" aria-live="polite"></div>`;
  await mountEditor(document.getElementById("pr-editor")!, startCode(p, runLang), `code.${LANG_EXT[runLang]}`, (code) => {
    try {
      localStorage.setItem(draftKey(p.id, runLang), code);
    } catch {
      /* full: the code stays in the editor */
    }
  });
}

// Browsers round timers (to 0.1 ms or more), so a very fast case can read 0.
const msText = (ms: number) => (ms < 0.1 ? "< 0.1 ms" : ms < 10 ? `${ms.toFixed(1)} ms` : `${Math.round(ms)} ms`);
function resultsHtml(r: RunResult, p: Problem): string {
  if (!r.ok) return `<div class="pr-res-head bad">${esc(r.phase === "time" ? "⏱ Time limit" : r.phase === "compile" ? "✗ Did not compile / start" : "✗ Not run")}</div><pre class="pr-code">${esc(r.message || "")}</pre>`;
  const ms = r.results.reduce((a, x) => a + (x.ms || 0), 0);
  const all = r.passed === r.total;
  let h = `<div class="pr-res-head ${all ? "good" : "bad"}">${all ? "✓" : "✗"} ${r.passed} of ${r.total} passed · ${msText(ms)} · ${r.where === "mac" ? "on the Mac" : "on this device"}</div>`;
  const names = p.fn?.params?.map((x) => x.name) || [];
  r.results.slice(0, 80).forEach((x, i) => {
    const t = p.tests[i];
    const icon = x.status === "pass" ? "✓" : x.status === "fail" ? "✗" : x.status === "error" ? "⚠" : "…";
    const open = x.status !== "pass";
    h += `<details class="pr-res ${x.status}" ${open && i < 5 ? "open" : ""}><summary>${icon} Case ${i + 1}${t?.note ? ` · ${esc(t.note)}` : ""}${x.ms != null ? ` <small>${msText(x.ms)}</small>` : ""}</summary>`;
    if (t) h += t.args.map((a, k) => `<div><b>${esc(names[k] || `arg ${k + 1}`)}</b> = <code>${esc(showValue(a, 400))}</code></div>`).join("");
    h += `<div><b>expected</b> <code>${esc(showValue(x.expected, 400))}</code></div>`;
    if (x.status !== "error" && x.status !== "notrun") h += `<div><b>got</b> <code>${esc(showValue(x.actual, 400))}</code></div>`;
    if (x.error) h += `<pre class="pr-code">${esc(x.error)}</pre>`;
    if (x.stdout.trim()) h += `<div class="st-note">printed:</div><pre class="pr-code">${esc(x.stdout.slice(0, 4000))}</pre>`;
    h += `</details>`;
  });
  if (r.results.length > 80) h += `<p class="st-note">${r.results.length - 80} more cases not shown.</p>`;
  return h;
}

async function runCode() {
  const p = problemOpen;
  if (!p || running) return;
  const out = document.getElementById("pr-results")!;
  const btn = document.querySelector<HTMLButtonElement>('[data-act="run-code"]');
  const code = hasEditor() ? editorCode() : startCode(p, runLang); // never run an empty editor by mistake
  const local = (LOCAL_LANGS as string[]).includes(runLang);
  const remote = remoteConf();
  if (!local && !remote) return toast("Set up the Mac runner in Settings to run Java and Rust.");
  if (!code.trim()) return toast("No code to run yet: write your solution, or load one.");
  running = true;
  if (btn) (btn.disabled = true), (btn.textContent = "Running…");
  out.innerHTML = `<p class="st-note">${local ? (runLang === "python" ? "Starting Python and running…" : "Running…") : "Sending to the Mac…"}</p>`;
  try {
    const r = local ? await runLocal(p, runLang as any, code, drivers, p.tests, runLimit()) : await runRemote(remote!, p, runLang as any, code);
    if (problemOpen === p) out.innerHTML = resultsHtml(r, p);
  } catch (e: any) {
    out.innerHTML = `<pre class="pr-code">${esc(e?.message || String(e))}</pre>`;
  } finally {
    running = false;
    if (btn) (btn.disabled = false), (btn.textContent = `Run ${p.tests.length} test${p.tests.length === 1 ? "" : "s"}`);
  }
}

// ---- same-Wi-Fi sync (lan.ts) -----------------------------------------------------------------------------
let lanState = "";
async function startWifiSync() {
  if (!lanAvailable() || vaultCfg?.lan?.enabled === false) return;
  lanState = await startLan(
    {
      device: () => cleanDevice(deviceName()),
      kind: () => deviceKind(),
      inventory: async () => buildInventory(cleanDevice(deviceName()), await allLocalBooks(), isCloudSynced),
      bookBytes: async (id) => {
        const b = await dbGetBook(id);
        if (b && !b.evicted && b.data?.byteLength) return b.data;
        const f = localItems().find((i) => i.id === id); // a book in one of this device's folders
        return f ? readFolderBook(f) : null;
      },
      vaultIndex: async () => {
        const v = await loadVault();
        return v ? { repo: v.repo, branch: v.branch, commit: v.commit, synced: v.synced, files: Object.fromEntries(Object.entries(v.files).map(([p, f]) => [p, f.sha])) } : null;
      },
      vaultFile: async (path) => {
        const f = (await loadVault())?.files[path];
        return f ? (f.big ? await bigText(f.sha) : f.text) : null;
      },
      progress: () => progressData(),
      git: () => vaultConf(), // sealed per paired device; lets a device without git connect itself
      audioSize: (id) => audioWeCanSend(id),
      audioBytes: (id, off, len) => audioChunk(id, off, len),
      importBook: importReceived,
    },
    vaultCfg?.lan?.port || 8790,
  ).catch((e) => String(e?.message || e));
}
/**
 * Same-Wi-Fi sync with every paired device that is around (on start, every 10 minutes, when the app comes back,
 * after pairing, and when GitHub cannot be reached):
 *   git     — a device without git takes the repository and token from one that has it (sealed with the pair key),
 *   notes   — the newer vault copy comes over (also a first copy for a device that has none),
 *   progress— merged both ways (each side pulls from the other).
 */
let wifiBusy = false;
async function wifiSync(): Promise<string | null> {
  if (wifiBusy || !lanAvailable() || !pairedDevices().length) return null;
  wifiBusy = true;
  const notes: string[] = [];
  let gotGit = false;
  let vaultChanged = false;
  try {
    for (const peer of pairedDevices()) {
      try {
        if (!vaultConf()) {
          const g = await peerGit(peer);
          if (g?.repo && g.token) {
            setVaultConf({ repo: g.repo, branch: g.branch || "main", token: g.token });
            gotGit = true;
            notes.push(`git connected from ${peer}`);
          }
        }
        const idx = await peerVaultIndex(peer);
        if (idx?.files) {
          const r = await adoptVaultFrom(idx, (p) => peerVaultFile(peer, p));
          if (r) {
            vaultChanged = true;
            notes.push(`${r.changed} note file${r.changed === 1 ? "" : "s"} from ${peer}`);
          }
        }
        const d = parseProgress("```json\n" + JSON.stringify(await peerProgress(peer)) + "\n```");
        if (d && mergeProgress(d)) {
          savePos();
          notes.push(`progress from ${peer}`);
        }
      } catch {
        /* that device is not on this Wi-Fi now */
      }
    }
  } finally {
    wifiBusy = false;
  }
  if (vaultChanged) {
    const v = await loadVault();
    if (v) {
      indexLibrary(libraryFromVault(v));
      pushCatalog();
    }
  }
  const msg = notes.length ? `Over Wi-Fi: ${notes.join(", ")}.` : null;
  if (msg) {
    statusLine = msg;
    rerender();
  }
  if (gotGit)
    void refreshLibrary(true)
      .then((m) => (statusLine = `${msg} ${m}`))
      .catch((e) => (statusLine = String(e?.message || e)))
      .finally(rerender);
  return msg;
}
/** No internet: bring notes and progress from paired devices on the same Wi-Fi. */
async function wifiFallback(): Promise<string | null> {
  const m = await wifiSync();
  return m ? `No internet. ${m}` : null;
}
let wifiTimer = 0;
function scheduleWifiSync() {
  if (wifiTimer) return;
  setTimeout(() => (void syncShared(), void syncTests(), void wifiSync()), 4000);
  wifiTimer = window.setInterval(() => (void syncShared(), void syncTests(), void wifiSync()), 10 * 60_000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void syncShared(), void syncTests(), void wifiSync();
    else void syncTests(); // leaving the app: send the answers just given
  });
}
window.addEventListener("lan-paired", (e) => {
  toast(`Paired with ${(e as CustomEvent).detail?.device}.`);
  if (settingsOpen()) openSheet();
  void wifiSync();
});
window.addEventListener("reader-lan-get", (e) => {
  const { id, from, title } = (e as CustomEvent).detail;
  toast(`Getting “${title}” from ${from}…`);
  void lanGetBook(from, id, (done, total) => {
    statusLine = `Getting “${title}” from ${from}: ${Math.round((100 * done) / total)}%`;
  })
    .then((t) => toast(`“${t}” is now on this device.`))
    .catch((err) => toast(String(err?.message || err)));
});
async function wifiSection(): Promise<string> {
  if (!lanAvailable()) return `<label class="st-label">Devices on this Wi-Fi</label><p class="st-note">Available in the Android and Mac apps.</p>`;
  const paired = pairedDevices();
  const seen = (await lanPeers().catch(() => [])).filter((p) => p.name !== cleanDevice(deviceName()));
  return `<label class="st-label">Devices on this Wi-Fi</label>
    <p class="st-note">This device: <b>${esc(cleanDevice(deviceName()))}</b> · ${esc(lanState || "starting…")} · port ${vaultCfg?.lan?.port || 8790}. Paired devices copy books and, without internet, notes and progress.</p>
    ${paired.map((p) => `<div class="su-step"><span>🔗 ${esc(p)} ${seen.some((s) => s.name === p) ? "· on this Wi-Fi" : ""}</span><button class="open-btn ghost" data-act="lan-forget" data-peer="${esc(p)}">Forget</button></div>`).join("")}
    ${seen.filter((s) => !paired.includes(s.name)).map((s) => `<div class="su-step"><span>📡 ${esc(s.name)} (${esc(s.kind)}) · not paired</span><button class="open-btn ghost" data-act="lan-fill" data-addr="${esc((s.addresses.find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a)) || s.addresses[0]) + ":" + s.port)}">Pair</button></div>`).join("")}
    <div class="st-actions"><button class="open-btn ghost" data-act="lan-code">Show a pairing code</button></div>
    <p class="st-note" id="lan-code-out"></p>
    <input class="st-input" id="lan-addr" placeholder="other device's address, e.g. 192.168.1.5:8790" autocomplete="off" spellcheck="false" aria-label="Other device's address">
    <input class="st-input" id="lan-pin" placeholder="6-digit code shown on the other device" inputmode="numeric" maxlength="6" autocomplete="off" aria-label="Pairing code">
    <div class="st-actions"><button class="open-btn ghost" data-act="lan-pair">Pair</button></div>`;
}

let reviewQ: Card[] = [];
let reviewI = 0;
let revealed = false;
let reviewTitle = "";
function startReview(list: Card[], title: string) {
  reviewQ = cardQueue(list);
  reviewI = 0;
  revealed = false;
  reviewTitle = title;
  if (!reviewQ.length) return toast("Nothing due here. Come back later.");
  show("review");
  renderReview();
}
const ivl = (days: number) => (days < 1 ? "10 min" : days < 30 ? `${days} d` : days < 365 ? `${Math.round(days / 30)} mo` : `${(days / 365).toFixed(1)} y`);
function renderReview() {
  const box = $("#study-review-body");
  $("#study-review-title").textContent = reviewTitle;
  const c = reviewQ[reviewI];
  if (!c) {
    box.innerHTML = `<div class="fc-done"><p>Done: ${reviewQ.length} card${reviewQ.length === 1 ? "" : "s"} reviewed.</p><button class="open-btn" data-act="review-close">Back</button></div>`;
    (box.querySelector("button") as HTMLElement)?.focus();
    return;
  }
  const md = (t: string) => marked.parse(obsidianToMarkdown(t), { async: false }) as string;
  const s = schedOf(c);
  const grades: Grade[] = ["again", "hard", "good", "easy"];
  box.innerHTML = `<div class="fc-meta">${reviewI + 1} / ${reviewQ.length} · ${esc(DECK_NAME(c.deck))}${isNew(c) ? " · new" : ""}</div>
    <div class="fc-card st-note-body"><div class="fc-front">${md(c.front)}</div>
    ${revealed ? `<hr><div class="fc-back">${md(c.back)}</div>` : ""}</div>
    <a class="wl fc-src" data-note="${esc(c.note)}" data-h="${esc(c.heading)}">${esc(c.note.split("/").pop()!.replace(/\.md$/, ""))}${c.heading ? " › " + esc(c.heading) : ""}</a>
    <div class="fc-actions">${revealed
      ? grades.map((g, i) => `<button class="open-btn fc-${g}" data-grade="${g}"><b>${g[0].toUpperCase() + g.slice(1)}</b><small>${ivl(nextSched(s, g).interval)} · ${i + 1}</small></button>`).join("")
      : `<button class="open-btn" data-act="reveal">Show answer <small>space</small></button>`}</div>`;
  box.querySelector<HTMLElement>(revealed ? '[data-grade="good"]' : '[data-act="reveal"]')?.focus();
}
function gradeCard(g: Grade) {
  const c = reviewQ[reviewI];
  if (!c || !revealed) return;
  grade(c, g);
  markProgress();
  if (g === "again") reviewQ.push(c); // see it again in this session
  reviewI++;
  revealed = false;
  renderReview();
}

// ---- search ---------------------------------------------------------------
function idRow(e: IdEntry): string {
  const id = e.kind === "topic" ? e.id.toUpperCase() : e.id;
  const sid = e.kind === "subtopic" ? ` data-sid="${esc(e.id)}"` : "";
  return `<button class="st-row st-idrow" data-note="${esc(e.path)}"${sid}><span class="st-row-main"><span class="st-row-title"><span class="st-mark-id">${esc(id)}</span> ${esc(e.title)}</span><span class="st-row-sub">${esc(e.kind === "topic" ? e.path.split("/").slice(-2, -1)[0].replace(/-/g, " ") : e.note)}</span></span></button>`;
}
/** Enter in the search box on an exact ID: open it at once. */
function openExactId(q: string): boolean {
  const p = parseIdQuery(q);
  const hit = p?.kind === "exact" ? findIds(ids(), q) : [];
  if (hit.length !== 1) return false;
  openNote(hit[0].path, { sid: hit[0].kind === "subtopic" ? hit[0].id : undefined });
  return true;
}
function renderSearch(body: HTMLElement, q: string) {
  const L = lib!;
  const ql = q.toLowerCase();
  let html = "";
  // IDs first: "pol4-02" (also POL4 2, pol4-2), a chapter "pol4", a subject "pol", subtopic 7 of each chapter "pol-07", "C05"
  const found = findIds(ids(), q);
  for (const e of found.slice(0, 50)) html += idRow(e);
  if (found.length > 50) html += `<p class="st-note">${found.length - 50} more IDs: type more of the ID.</p>`;
  for (const c of L.chapters.filter((c) => c.title.toLowerCase().includes(ql))) html += chapterRow(c);
  const hits: { n: Note; i: number; title: boolean }[] = [];
  for (const n of L.notes) {
    if (n.title.toLowerCase().includes(ql)) hits.push({ n, i: -1, title: true });
    else {
      const i = n.text.toLowerCase().indexOf(ql);
      if (i >= 0) hits.push({ n, i, title: false });
    }
  }
  hits.sort((a, b) => Number(b.title) - Number(a.title));
  for (const h of hits.slice(0, 60)) {
    const snip =
      h.i >= 0
        ? esc(h.n.text.slice(Math.max(0, h.i - 50), h.i)) +
          "<mark>" +
          esc(h.n.text.slice(h.i, h.i + q.length)) +
          "</mark>" +
          esc(h.n.text.slice(h.i + q.length, h.i + q.length + 60))
        : esc(h.n.path);
    html += `<button class="st-row" data-note="${esc(h.n.path)}" data-find="${esc(q)}"><span class="st-row-main"><span class="st-row-title">${esc(h.n.title)}</span><span class="st-row-sub">${snip}</span></span></button>`;
  }
  for (const pr of problems.filter((p) => p.title.toLowerCase().includes(ql) || p.tags.some((t) => t.toLowerCase() === ql)).slice(0, 30))
    html += problemRow(pr);
  for (const p of L.pages.filter((p) => p.title.toLowerCase().includes(ql)))
    html += `<button class="st-row" data-page="${esc(p.path)}"><span class="st-row-main"><span class="st-row-title">${icon("page")} ${esc(p.title)}</span></span></button>`;
  body.innerHTML = html || `<p class="st-note">Nothing found for “${esc(q)}”.</p>`;
}

// ---- chapter page ----------------------------------------------------------
function openChapter(key: string) {
  openChapterKey = key;
  show("chapter");
  renderChapter();
}

/** Chips to choose what to hear: kind, voice, version. Used on the chapter page and in the player's sheet. */
function choiceChips(c: Chapter, cur: Track, playingPart?: string): string {
  const alt = alternatives(c.tracks, cur, playingPart);
  const state = (t: Track) => (downloads[t.id] ? "✓" : inflight.has(t.id) ? `<span data-dl="${t.id}"></span>` : "");
  const lacks = (t: Track) => !!playingPart && t.marks.some((m) => m.id) && !t.marks.some((m) => m.id === playingPart);
  const chip = (t: Track, label: string, on: boolean, star = false) =>
    `<button class="chip vc-chip ${on ? "on" : ""}" data-pick="${t.id}" ${lacks(t) ? 'data-lacks="1"' : ""} aria-pressed="${on}">
      <span>${esc(label)}${star ? " ★" : ""}</span><small>${state(t)}</small></button>`;
  let h = "";
  if (alt.kinds.length > 1)
    h += `<h3 class="st-h">Listen to</h3><div class="chip-row st-wrap">${alt.kinds.map((k) => chip(k.track, k.kind, k.kind === typeOf(cur))).join("")}</div>`;
  h += `<h3 class="st-h">Voice</h3><div class="chip-row st-wrap">${alt.voices.map((v) => chip(v.track, v.voice, v.voice === cur.voice, v.voice === cfg.voice)).join("")}</div>`;
  if (alt.versions.length > 1)
    h += `<h3 class="st-h">Version <small class="st-hint">of ${esc(cur.voice)}</small></h3><div class="chip-row st-wrap">${alt.versions
      .map((v) => chip(v.track, variantLabel(v.variant), v.track.id === cur.id))
      .join("")}</div>`;
  return h;
}

function renderChapter() {
  const c = lib?.chapters.find((x) => x.key === openChapterKey);
  if (!c) return;
  $("#study-chapter-title").textContent = c.title;
  const track = pickTrack(c, cfg.voice, chosen[c.key]);
  const upIdx = st.upNext.indexOf(c.key);
  let html = `<div class="st-sub">${esc(c.subject)}${c.idPrefix ? ` · IDs <code>${esc(c.idPrefix)}-…</code>` : ""}</div>
    <div class="st-actions">
      ${c.note ? `<button class="open-btn" data-note="${esc(c.note)}" data-h="${esc(c.heading || "")}">${ICON.note} Read the note</button>` : ""}
      ${c.pages.map((p) => `<button class="open-btn ghost" data-page="${esc(p)}">${icon("page")} ${esc(p.split("/").pop()!.replace(/\.html$/, ""))}</button>`).join("")}
      <button class="open-btn ghost" data-upnext="${esc(c.key)}">${upIdx >= 0 ? "✓ In Up next" : "＋ Up next"}</button>
    </div>`;
  if (!c.tracks.length || !track) {
    $("#study-chapter-body").innerHTML = html + `<p class="st-note">No audio for this chapter yet.</p>`;
    return;
  }
  html += choiceChips(c, now?.chapter.key === c.key ? now.track : track);
  if (track) {
    // a per-subtopic set: play/download it as one; the Parts list runs through every file
    const si = setInfo(c, track);
    const files = si.files;
    const many = files.length > 1;
    const cur = files.find((x) => x.id === now?.track.id) || files.slice().sort((a, b) => (positions[b.id]?.updated || 0) - (positions[a.id]?.updated || 0))[0] || track;
    const p = positions[cur.id];
    const have = files.every((x) => downloads[x.id] && !removing.has(x.id));
    const busy = files.some((x) => inflight.has(x.id));
    const partsN = files.reduce((n, x) => n + x.marks.length, 0);
    html += `<div class="st-track">
      <div><b>${fmt(si.total)}</b> · ${mb(si.size)} · ${partsN} parts${many ? ` in ${files.length} files` : ""}${p ? ` · at ${many ? `${esc(cur.sid || "")} ` : ""}${fmt(p.t)}${p.finished ? " (finished)" : ""}` : ""}</div>
      <div class="st-actions">
        <button class="open-btn" data-play="${cur.id}">${ICON.play} ${p && !p.finished && p.t > 5 ? "Resume" : "Play"}</button>
        ${have ? `<button class="open-btn ghost" data-rm="${track.id}">Remove ${hereName().replace("on ", "from ")}</button>` : busy ? files.map((x) => dlChip(x.id)).join("") : `<button class="open-btn ghost" data-get="${track.id}">⬇︎ Download${many ? ` ${files.length} files` : ""}</button>`}
      </div></div>
      <h3 class="st-h">Parts</h3><div class="st-marks">`;
    let offset = 0;
    for (const f of files) {
      const curMark = now?.track.id === f.id ? markAt(f, now.pos) : -1;
      f.marks.forEach((m, i) => {
        html += `<button class="st-mark ${i === curMark ? "on" : ""}" data-seek="${f.id}" data-t="${m.t}">
        <span class="st-mark-t">${fmt(offset + m.t)}</span><span class="st-mark-title">${esc(m.title)}</span>
        ${m.id ? `<span class="st-mark-id" data-sidnote="${esc(c.note || "")}" data-sid="${m.id}">${m.id}</span>` : ""}${!have && !downloads[f.id] && many ? `<small class="st-mark-dl">not here</small>` : ""}</button>`;
      });
      offset += f.duration || 0;
    }
    html += `</div>`;
  }
  $("#study-chapter-body").innerHTML = html;
}

// ---- note view ---------------------------------------------------------------
function resolveNote(ref: string): Note | null {
  if (!lib) return null;
  const byPath = lib.notes.find((n) => n.path === ref);
  if (byPath) return byPath;
  const stem = ref.split("/").pop()!.replace(/\.md$/, "").toLowerCase();
  return noteByStem.get(stem) || null;
}

// ---- editing a note (like Obsidian's edit mode): the Markdown in a text box, saved to git as one commit ----------
// Turned on in Settings → Sync for all devices (shared section "edit"); "only pulls" keeps one device read-only.
// A save goes through only if git still has the copy the edit started from (vault.ts → putNoteFile); otherwise
// Reader shows that the note changed elsewhere and asks which copy to keep. Unsaved text is kept as a draft.
const EDIT_KEY = "notes:edit";
const PULL_KEY = "notes:pullOnly";
const DRAFT = "note:draft:";
const editOn = () => localStorage.getItem(EDIT_KEY) === "1";
const pullOnly = () => localStorage.getItem(PULL_KEY) === "1";
const canEdit = () => editOn() && !pullOnly() && !!vaultConf();
// Which mode a note opens in: the mode last used for that note on this device ("note:mode:<path>"), else the default
// for notes (Read) or, for a note just made in Reader, the default for new notes (Edit). Both defaults are shared.
const OPEN_KEY = "notes:openMode";
const NEW_KEY = "notes:newMode";
const MODE = "note:mode:";
type NoteMode = "read" | "edit";
const openMode = (): NoteMode => (localStorage.getItem(OPEN_KEY) === "edit" ? "edit" : "read");
const newMode = (): NoteMode => (localStorage.getItem(NEW_KEY) === "read" ? "read" : "edit");
function lastMode(path: string): NoteMode | null {
  const m = localStorage.getItem(MODE + path);
  return m === "edit" || m === "read" ? m : null;
}
function rememberMode(path: string, m: NoteMode) {
  try {
    localStorage.setItem(MODE + path, m);
  } catch {
    /* private mode */
  }
}
let editing: { path: string; sha: string; orig: string; theirs?: { sha: string; text: string } } | null = null;
let draftTimer = 0;
function readDraft(path: string): { sha: string; text: string } | null {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT + path) || "null");
    return d && typeof d.text === "string" && typeof d.sha === "string" ? d : null;
  } catch {
    return null;
  }
}
function writeDraft(path: string, sha: string, text: string) {
  try {
    localStorage.setItem(DRAFT + path, JSON.stringify({ sha, text, at: Date.now() }));
  } catch {
    /* storage full: the text is still in the box */
  }
}
const dropDraft = (path: string) => localStorage.removeItem(DRAFT + path);
const editorBox = () => document.getElementById("note-editor") as HTMLTextAreaElement | null;
function paintEditChip() {
  const b = document.getElementById("study-note-edit");
  if (!b) return;
  b.hidden = !canEdit() || !noteOpen?.path.endsWith(".md");
  b.textContent = editing ? "Done" : "Edit";
  b.setAttribute("aria-pressed", String(!!editing));
  b.title = editing ? "Stop editing (changes not saved stay as a draft)" : "Edit this note's text";
}
function redrawNote() {
  const n = noteOpen;
  if (!n) return;
  const body = $("#study-note-body");
  body.innerHTML = renderNote(n);
  decorate(body, n.path);
  markSkips(body);
  applySkips(body);
}
function editState(html: string) {
  const st = document.getElementById("ne-state");
  if (st) st.innerHTML = html;
}
async function startEdit() {
  const n = noteOpen;
  if (!n || !canEdit()) return;
  const src = await noteSource(n.path);
  if (!src) return toast("This note is not in this device's git copy yet. Sync first (Settings → Sync).");
  const draft = readDraft(n.path);
  const useDraft = !!draft && draft.text !== src.text;
  if (noteOpen !== n) return; // another note was opened while the text loaded
  editing = { path: n.path, sha: useDraft ? draft!.sha : src.sha, orig: src.text };
  rememberMode(n.path, "edit");
  const body = $("#study-note-body");
  body.innerHTML = `<div class="ne-wrap">
    <p id="ne-state" class="ne-state" role="status">${useDraft ? "Your unsaved changes from before are back." : ""}</p>
    <div class="ne-bar"><span class="ne-path">${esc(n.path)}</span><button class="open-btn ghost" data-act="edit-cancel">Cancel</button><button class="open-btn" data-act="edit-save">Save and push</button></div>
    <textarea id="note-editor" class="ne-text" spellcheck="true" autocapitalize="sentences" aria-label="Text of ${esc(n.title)} (Markdown)"></textarea>
  </div>`;
  const ta = editorBox()!;
  ta.value = useDraft ? draft!.text : src.text;
  ta.addEventListener("input", () => {
    clearTimeout(draftTimer);
    draftTimer = window.setTimeout(() => editing && writeDraft(editing.path, editing.sha, ta.value), 600);
  });
  body.scrollTop = 0;
  paintEditChip();
  ta.focus({ preventScroll: true });
}
/** Leave edit mode. The text stays as a draft when it differs from git, unless `discard`. `remember` = the user chose
 * Read for this note (false when Reader leaves edit mode only because another screen opens). */
function endEdit(discard = false, remember = true) {
  if (!editing) return;
  if (remember) rememberMode(editing.path, "read");
  clearTimeout(draftTimer);
  const ta = editorBox();
  if (discard || !ta || ta.value === editing.orig) dropDraft(editing.path);
  else {
    writeDraft(editing.path, editing.sha, ta.value);
    toast("Not saved yet: your changes are kept as a draft. Tap Edit to go on.");
  }
  editing = null;
  redrawNote();
  paintEditChip();
}
async function saveEdit(force = false) {
  const ta = editorBox();
  if (!editing || !ta) return;
  const e = editing;
  const text = ta.value;
  if (text === e.orig && !force) return endEdit(true);
  const btns = [...document.querySelectorAll<HTMLButtonElement>(".ne-wrap button")];
  btns.forEach((b) => (b.disabled = true));
  editState("Saving to git…");
  try {
    const file = e.path.split("/").pop()!.replace(/\.md$/, "");
    const base = force && e.theirs ? e.theirs.sha : e.sha;
    await putNoteFile(e.path, text, base, `Edit: ${file} (${cleanDevice(deviceName())})`, force);
    dropDraft(e.path);
    rememberMode(e.path, "read");
    const n = noteOpen;
    renderedNotes.delete(e.path);
    if (n && n.path === e.path) {
      n.text = text;
      n.title = text.match(/^# (.+)$/m)?.[1].trim() || n.title;
      $("#study-note-title").textContent = n.title;
    }
    editing = null;
    redrawNote();
    paintEditChip();
    toast("Saved and pushed to git.");
    void refreshLibrary().catch(() => {}); // the commit moved the branch: the index, cards and tests follow
  } catch (err: any) {
    btns.forEach((b) => (b.disabled = false));
    writeDraft(e.path, e.sha, text);
    if (err instanceof NoteConflict) {
      e.theirs = { sha: err.sha, text: err.theirs };
      editState(`<b>This note changed on another device since you opened it.</b> Nothing was saved; your text is kept.
        <span class="ne-choice"><button class="open-btn" data-act="edit-mine">Keep mine (replace theirs)</button><button class="open-btn ghost" data-act="edit-theirs">Take theirs (drop mine)</button></span>`);
    } else editState(`<b>Not saved.</b> ${esc(err?.message || String(err))} Your text is kept as a draft.`);
  }
}
function takeTheirs() {
  const ta = editorBox();
  if (!editing?.theirs || !ta) return;
  ta.value = editing.theirs.text;
  editing = { path: editing.path, sha: editing.theirs.sha, orig: editing.theirs.text };
  dropDraft(editing.path);
  if (noteOpen && noteOpen.path === editing.path) (noteOpen.text = editing.orig), renderedNotes.delete(editing.path);
  editState("This is the newer copy from git. Edit it, or Cancel.");
}

/** "＋ New note" in a Library folder: ask for a name, make the file in git, open it (in Edit by default). */
function newNoteForm() {
  const slot = document.getElementById("nn-slot");
  if (!slot || !canEdit()) return;
  slot.innerHTML = `<form class="nn-form" id="nn-form">
    <label class="nn-label" for="nn-name">New note in ${esc(folderLabel(notesFolder.split("/").pop() || notesFolder))}</label>
    <input class="st-input" id="nn-name" placeholder="Note name" autocomplete="off" required maxlength="120">
    <p class="st-note" id="nn-state" role="status"></p>
    <div class="st-actions"><button class="open-btn" type="submit">Create</button><button class="open-btn ghost" type="button" data-act="new-note-cancel">Cancel</button></div>
  </form>`;
  const form = document.getElementById("nn-form") as HTMLFormElement;
  const inp = document.getElementById("nn-name") as HTMLInputElement;
  inp.focus();
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    void createNote(inp.value);
  });
}
async function createNote(raw: string) {
  const state = document.getElementById("nn-state");
  const say = (t: string) => state && (state.textContent = t);
  const name = raw.replace(/\.md$/i, "").replace(/[\\/:*?"<>|#^\[\]]+/g, " ").replace(/\s+/g, " ").trim();
  if (!name) return say("Give the note a name (no / \\ : * ? \" < > | # ^ [ ]).");
  const path = `${notesFolder}/${name}.md`;
  const v = await loadVault();
  if (!v || !newNotePath(path, v.files)) return say(`There is already a note called “${name}” here. Pick another name.`);
  const btns = [...document.querySelectorAll<HTMLButtonElement>("#nn-form button")];
  btns.forEach((b) => (b.disabled = true));
  say("Making the note in git…");
  try {
    await createNoteFile(path, `# ${name}\n\n`, `New note: ${name} (${cleanDevice(deviceName())})`);
    const fresh = await loadVault();
    if (fresh) indexLibrary(libraryFromVault(fresh)); // the note is in the library at once; the next sync confirms it
    openNote(path, { fresh: true });
    void refreshLibrary().catch(() => {});
  } catch (err: any) {
    btns.forEach((b) => (b.disabled = false));
    say(err?.message || String(err));
  }
}

function openNote(ref: string, opts: { heading?: string; sid?: string; find?: string; fresh?: boolean } = {}) {
  const n = resolveNote(ref);
  if (!n) {
    const p = pageByStem.get(ref.split("/").pop()!.toLowerCase());
    if (p) return openPage(p.path);
    toast(`Note not in the library: ${ref}`);
    return;
  }
  pushRecent(n.path);
  const body = $("#study-note-body");
  if (editing) endEdit(false, false);
  if (noteOpen !== n) {
    noteOpen = n;
    body.innerHTML = renderNote(n);
    decorate(body, n.path);
    markSkips(body);
    applySkips(body);
  }
  $("#study-note-title").textContent = n.title;
  $("#study-note-toc").hidden = true;
  closeSkipPanel();
  paintSkipChip();
  const nc = cardsByNote.get(n.path)?.length || 0;
  $("#study-note-cards").hidden = !nc;
  $("#study-note-cards").textContent = `${nc} cards`;
  const nq = allQuestions().filter((q) => q.note === n.path).length;
  $("#study-note-test").hidden = !nq;
  $("#study-note-test").textContent = `Test · ${nq}`;
  const np = problemsNote.get(n.path)?.length || 0;
  $("#study-note-practice").hidden = !np;
  $("#study-note-practice").innerHTML = `${icon("code")} ${np} problem${np === 1 ? "" : "s"}`;
  show("note");
  paintFollow();
  paintBundleBar(n.path);
  paintEditChip();
  // a jump to a place in the note (a heading, a subtopic, a search hit) always shows it in Read
  const mode = lastMode(n.path) || (opts.fresh ? newMode() : openMode());
  if (mode === "edit" && canEdit() && n.path.endsWith(".md") && !opts.heading && !opts.sid && !opts.find) return void startEdit();
  requestAnimationFrame(() => {
    let target: HTMLElement | null = null;
    if (opts.sid) target = findSubtopic(body, opts.sid);
    // the subtopic moved to another note (chapters became syllabus topics, 3 Dec 2026): open it there
    if (!target && opts.sid) {
      const e = ids().byId.get(opts.sid);
      if (e && e.path !== n.path) return openNote(e.path, { sid: opts.sid });
    }
    if (!target && opts.heading) target = findHeading(body, opts.heading);
    if (!target && opts.find) target = findText(body, opts.find);
    target = revealFor(body, target); // a skipped part opens when you go to something inside it
    if (target) {
      target.scrollIntoView({ block: "start" });
      flash(target);
    } else body.scrollTop = 0;
  });
}

function findText(root: HTMLElement, q: string): HTMLElement | null {
  const ql = q.toLowerCase();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode())
    if ((n.textContent || "").toLowerCase().includes(ql)) return n.parentElement;
  return null;
}

function flash(el: HTMLElement) {
  el.classList.remove("st-flash");
  void el.offsetWidth;
  el.classList.add("st-flash");
}

// The open note follows the audio: scroll to the subtopic being read.
let lastFollowed = "";
function followAudio() {
  if (!follow || !now || !noteOpen || stack[stack.length - 1] !== "note") return;
  const i = markAt(now.track, now.pos);
  const sid = i >= 0 ? now.track.marks[i].id : undefined;
  if (!sid || sid === lastFollowed) return;
  // the chapter's note, or a note that a part of it moved to
  if (now.chapter.note !== noteOpen.path && !findSubtopic($("#study-note-body"), sid)) return;
  lastFollowed = sid;
  const el = revealFor($("#study-note-body"), findSubtopic($("#study-note-body"), sid));
  if (el) {
    el.scrollIntoView({ block: "start", behavior: "smooth" });
    flash(el);
  }
}

function paintFollow() {
  const b = $("#study-follow");
  const relevant = !!now && !!noteOpen && now.chapter.note === noteOpen.path;
  b.hidden = !relevant;
  b.classList.toggle("on", follow);
}

// ---- page view -----------------------------------------------------------------
// Interactive pages (src/pageView.ts): libraries inline from public/page-assets/, a storage of their own kept here
// per page ("page:<path>"), and links handed back to Reader.
let pageManifest: Promise<Record<string, string>> | null = null;
const assetText = new Map<string, Promise<string | null>>();
const assetData = new Map<string, Promise<string | null>>();
const fetchAsset = (f: string) => fetch(`/page-assets/${f}`).then((r) => (r.ok ? r : Promise.reject(new Error(String(r.status)))));
const pageAssets: PageAssets = {
  text: async (url) => {
    pageManifest ||= fetch("/page-assets/manifest.json").then((r) => r.json()).catch(() => ({}));
    const f = (await pageManifest)[url];
    if (!f) return null;
    if (!assetText.has(f)) assetText.set(f, fetchAsset(f).then((r) => r.text()).catch(() => null));
    return assetText.get(f)!;
  },
  data: (file) => {
    if (!assetData.has(file))
      assetData.set(
        file,
        fetchAsset(file)
          .then((r) => r.blob())
          .then((b) => new Promise<string | null>((res) => {
            const fr = new FileReader();
            fr.onload = () => res(String(fr.result).replace(/^data:[^;,]*/, `data:${/\.woff2$/.test(file) ? "font/woff2" : b.type || "application/octet-stream"}`));
            fr.onerror = () => res(null);
            fr.readAsDataURL(b);
          }))
          .catch(() => null),
      );
    return assetData.get(file)!;
  },
};
let pageOpen = ""; // path of the page on screen
const pageErrors: string[] = []; // script errors the open pages reported (for the console and tests)
const pageStoreKey = (path: string) => `page:${path}`;
function pageStore(path: string): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(pageStoreKey(path)) || "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}
async function showPageHtml(p: Page, html: string) {
  const ready = await preparePage(html, pageStore(p.path), pageAssets);
  if (stack[stack.length - 1] === "page" && pageOpen === p.path) $<HTMLIFrameElement>("#study-page-frame").srcdoc = ready;
}
function openPage(path: string) {
  const p = lib?.pages.find((x) => x.path === path) || pageByStem.get(path.toLowerCase()) || pageByStem.get(path.split("/").pop()!.replace(/\.html?$/i, "").toLowerCase());
  if (!p) return toast("Page not in the library");
  pageOpen = p.path;
  $("#study-page-title").textContent = p.title;
  const frame = $<HTMLIFrameElement>("#study-page-frame");
  frame.srcdoc = "";
  show("page");
  if (p.big && !p.html) {
    void bigText(p.sha!).then((html) => {
      if (html) void showPageHtml(p, html);
      else if (pageOpen === p.path) frame.srcdoc = "<p>This page is not on the device yet. Sync the notes (Settings).</p>";
    });
  } else void showPageHtml(p, p.html);
}
/** What a page posts: its storage, or a link to follow. */
function onPageMessage(e: MessageEvent) {
  const frame = $<HTMLIFrameElement>("#study-page-frame");
  if (e.source !== frame.contentWindow || !pageOpen) return;
  const d = e.data as PageMsg;
  if (d?.rp === "store" && d.local && typeof d.local === "object") {
    try {
      if (Object.keys(d.local).length) localStorage.setItem(pageStoreKey(pageOpen), JSON.stringify(d.local));
      else localStorage.removeItem(pageStoreKey(pageOpen));
    } catch {
      toast("This page's saved state is too big to keep.");
    }
  } else if (d?.rp === "error") {
    pageErrors.push(`${pageOpen}: ${d.msg} ${d.src}`.trim());
    console.warn("page error", pageOpen, d.msg, d.src);
  } else if (d?.rp === "link" && typeof d.href === "string") {
    const t = linkTarget(d.href, pageOpen);
    if (t.kind === "web") void openExternal(t.url);
    else if (t.kind === "page") openPage(t.path);
    else if (t.kind === "note") openNote(t.path, { heading: t.heading });
    else if (t.kind === "id" && !openExactId(t.q)) {
      goTab("library");
      $<HTMLInputElement>("#study-q").value = t.q;
      renderHome();
    }
  }
}

// ---- mini player -------------------------------------------------------------------
let bundleBarKey = "";
/** The ▶/⏸ on chapter rows follows play and pause from anywhere (player, notification, headset), without redrawing the list. */
let rowPlayKey = "";
function paintRowPlay() {
  const k = now ? `${now.chapter.key}|${now.playing}` : "";
  if (k === rowPlayKey) return;
  rowPlayKey = k;
  // Today's "Continue listening" card shows where you are: redraw it when playback pauses (it is drawn once per visit)
  if (now && !now.playing && section === "today" && document.querySelectorAll(".st-screen.open").length === 1 && $("#study-home").classList.contains("open"))
    renderHome();
  document.querySelectorAll<HTMLElement>(".st-bundle-play[data-play]").forEach((b) => {
    const c = trackIndex.get(b.dataset.play!)?.chapter;
    if (!c) return;
    const on = !!now && now.chapter.key === c.key && now.playing;
    if (b.dataset.on === String(on)) return;
    b.dataset.on = String(on);
    b.innerHTML = on ? ICON.pause : ICON.play;
    b.setAttribute("aria-label", `${on ? "Pause" : "Listen to"} ${c.title}`);
  });
}

function paintPlayer() {
  // the chapter note's Listen bar follows play and pause (redrawn only when that changes)
  const bk = `${noteOpen?.path || ""}|${now?.track.id || ""}|${!!now?.playing}`;
  if (bk !== bundleBarKey && stack[stack.length - 1] === "note" && noteOpen) {
    bundleBarKey = bk;
    paintBundleBar(noteOpen.path);
  }
  paintRowPlay();
  const bar = $("#study-player");
  if (!now) {
    bar.hidden = true;
    closeFull();
    return;
  }
  bar.hidden = false;
  const i = markAt(now.track, now.pos);
  const mark = i >= 0 ? now.track.marks[i] : null;
  $("#sp-title").textContent = mark ? mark.title : now.chapter.title;
  $("#sp-sub").textContent = `${now.chapter.title} · ${now.track.voice}`;
  $("#sp-time").textContent = `${fmt(now.pos)} / ${fmt(now.dur)}`;
  $("#sp-play").innerHTML = now.playing ? ICON.pause : ICON.play;
  $("#sp-rate").textContent = `${cfg.rate}×`;
  $("#sp-voice-name").textContent = pendingSwitch ? "…" : now.track.voice;
  paintFull();
  $("#sp-voice").hidden = now.chapter.tracks.length < 2;
  const seek = $<HTMLInputElement>("#sp-seek");
  if (!seeking) {
    seek.max = String(Math.max(1, now.dur));
    seek.value = String(now.pos);
    seek.style.setProperty("--pct", `${(100 * now.pos) / Math.max(1, now.dur)}%`);
  }
  // keep the current part highlighted on an open chapter page
  if (stack[stack.length - 1] === "chapter")
    for (const el of document.querySelectorAll<HTMLElement>(".st-mark")) {
      const on = el.dataset.seek === now.track.id && Number(el.dataset.t) === mark?.t;
      if (on !== el.classList.contains("on")) el.classList.toggle("on", on);
    }
}
let seeking = false;

// ---- settings sheet --------------------------------------------------------------------
// ---- full player ------------------------------------------------------------------------
// Opens from the mini player. Two scrubbers: the part you are in (fine) and the whole track; both show the exact time
// while you drag. Tap the time to type one ("1:02:33", "62:33" or minutes "62").
let fullOpen = false;
let fullDrag = false;
let fullTrack = "";
let fullPart = -2;
const partEnd = (t: Track, i: number) => (i + 1 < t.marks.length ? t.marks[i + 1].t : t.duration);

/** "1:02:33" → 3753, "62:33" → 3753, "62" → 62 minutes. null when it cannot be read. */
export function parseTime(s: string): number | null {
  const t = s.trim().replace(/[.,]/g, ":");
  if (!t) return null;
  if (/^\d+$/.test(t)) return Number(t) * 60;
  if (!/^\d+(:\d{1,2}){1,2}$/.test(t)) return null;
  const parts = t.split(":").map(Number);
  if (parts.slice(1).some((x) => x > 59)) return null;
  return parts.reduce((a, x) => a * 60 + x, 0);
}

function openFull() {
  if (!now) return;
  fullOpen = true;
  fullTrack = "";
  fullPart = -2;
  $("#study-full").hidden = false;
  paintFull();
  $("#study-full .sf-body").scrollTop = 0;
  const list = $("#sf-parts");
  const on = list.querySelector<HTMLElement>(".st-mark.on");
  if (on) list.scrollTop = on.offsetTop - list.clientHeight / 3; // only the list scrolls (it is the offset parent)
}
function closeFull() {
  fullOpen = false;
  $("#study-full").hidden = true;
  $("#sf-goto").hidden = true;
}

function paintFull() {
  if (!fullOpen) return;
  if (!now) return closeFull();
  const t = now.track;
  const dur = Math.max(1, now.dur || t.duration);
  const files = setOf(now.chapter.tracks, t); // one file, or every per-subtopic file of the set
  const setId = files.map((f) => f.id).join(",");
  if (fullTrack !== setId) {
    // new track or set: parts list and part ticks on the whole-track bar
    fullTrack = setId;
    let offset = 0;
    $("#sf-parts").innerHTML = files
      .map((f) => {
        const h = f.marks
          .map(
            (m) => `<button class="st-mark" data-seek="${f.id}" data-t="${m.t}"><span class="st-mark-t">${fmt(offset + m.t)}</span><span class="st-mark-title">${esc(m.title)}</span>${m.id ? `<span class="st-mark-id">${esc(m.id)}</span>` : ""}</button>`,
          )
          .join("");
        offset += f.duration || 0;
        return h;
      })
      .join("");
    $("#sf-ticks").innerHTML = t.marks.map((m) => `<i style="left:${(100 * m.t) / dur}%"></i>`).join("");
  }
  const i = markAt(t, now.pos);
  const m = i >= 0 ? t.marks[i] : null;
  const a = m ? m.t : 0;
  const b = m ? partEnd(t, i) : dur;
  $("#sf-chapter-title").textContent = now.chapter.title;
  $("#sf-part").textContent = m?.title || now.chapter.title;
  $("#sf-voice").innerHTML = `🎙 ${esc(t.voice)} · ${esc(trackLabel(t))}`;
  ($("#sf-voice") as HTMLElement).hidden = now.chapter.tracks.length < 2;
  const before = files.slice(0, Math.max(0, files.findIndex((f) => f.id === t.id))).reduce((n, f) => n + f.marks.length, 0);
  const allParts = files.reduce((n, f) => n + f.marks.length, 0);
  $("#sf-partno").textContent = allParts ? `Part ${before + i + 1} of ${allParts}` : "";
  $("#sf-play").innerHTML = now.playing ? ICON.pause : ICON.play;
  $("#sf-rate").textContent = `${cfg.rate}×`;
  if (!fullDrag) {
    const ps = $<HTMLInputElement>("#sf-pseek");
    ps.min = String(a);
    ps.max = String(Math.max(a + 1, b));
    ps.value = String(now.pos);
    ps.style.setProperty("--pct", `${(100 * (now.pos - a)) / Math.max(1, b - a)}%`);
    const ws = $<HTMLInputElement>("#sf-seek");
    ws.max = String(dur);
    ws.value = String(now.pos);
    ws.style.setProperty("--pct", `${(100 * now.pos) / dur}%`);
    $("#sf-ppos").textContent = fmt(now.pos - a);
    $("#sf-plen").textContent = `−${fmt(b - now.pos)} of ${fmt(b - a)}`;
    $("#sf-pos").textContent = fmt(now.pos);
    $("#sf-left").textContent = `−${fmt(dur - now.pos)} of ${fmt(dur)}`;
  }
  for (const el of document.querySelectorAll<HTMLElement>("#sf-parts .st-mark"))
    el.classList.toggle("on", el.dataset.seek === t.id && !!m && Number(el.dataset.t) === m.t);
  if (before + i !== fullPart) {
    // a new part (played on, jumped, typed a time): keep it in view in the list
    fullPart = before + i;
    const list = $("#sf-parts");
    const on = list.querySelector<HTMLElement>(".st-mark.on");
    if (on) list.scrollTo({ top: on.offsetTop - list.clientHeight / 3, behavior: "smooth" });
  }
}

/** While dragging a scrubber: the exact time (and the part there) above the thumb. */
function scrubBubble(input: HTMLInputElement, bubble: HTMLElement, label: (v: number) => string) {
  const v = Number(input.value);
  const lo = Number(input.min) || 0;
  const hi = Number(input.max) || 1;
  const share = (v - lo) / Math.max(1e-9, hi - lo);
  bubble.hidden = false;
  bubble.textContent = label(v);
  const w = input.getBoundingClientRect().width;
  const bw = bubble.getBoundingClientRect().width;
  bubble.style.left = `${Math.min(w - bw, Math.max(0, share * w - bw / 2))}px`;
  input.style.setProperty("--pct", `${share * 100}%`);
}

function initFull() {
  const ws = $<HTMLInputElement>("#sf-seek");
  const ps = $<HTMLInputElement>("#sf-pseek");
  const partAt = (v: number) => {
    if (!now) return "";
    const k = markAt(now.track, v);
    return k >= 0 ? now.track.marks[k].title : "";
  };
  ws.addEventListener("input", () => {
    fullDrag = true;
    scrubBubble(ws, $("#sf-bubble"), (v) => `${fmt(v)}${partAt(v) ? " · " + partAt(v) : ""}`);
  });
  ps.addEventListener("input", () => {
    fullDrag = true;
    const a = Number(ps.min);
    scrubBubble(ps, $("#sf-pbubble"), (v) => `${fmt(v - a)} into the part · ${fmt(v)}`);
  });
  for (const [el, bubble] of [[ws, "#sf-bubble"], [ps, "#sf-pbubble"]] as const)
    el.addEventListener("change", () => {
      fullDrag = false;
      $(bubble).hidden = true;
      cmd("seek", Number(el.value));
      paintFull();
      paintPlayer();
    });
  $("#sf-close").addEventListener("click", closeFull);
  $("#sf-chapter").addEventListener("click", () => {
    if (!now) return;
    const key = now.chapter.key;
    closeFull();
    if (!stack.length) void openStudy().then(() => openChapter(key));
    else openChapter(key);
  });
  $("#sf-play").addEventListener("click", () => cmd("toggle"));
  $("#sf-back").addEventListener("click", () => cmd("skip", -30));
  $("#sf-fwd").addEventListener("click", () => cmd("skip", 30));
  $("#sf-prev").addEventListener("click", () => jumpMark(-1));
  $("#sf-next").addEventListener("click", () => jumpMark(1));
  $("#sf-voice").addEventListener("click", openVoiceSheet);
  $("#sf-rate").addEventListener("click", () => $("#sp-rate").click());
  $("#sf-note").addEventListener("click", () => {
    closeFull();
    $("#sp-note").click();
  });
  $("#study-full").addEventListener("click", (e) => {
    const n = (e.target as HTMLElement).closest<HTMLElement>("[data-nudge]");
    if (n && now) cmd("seek", Math.max(0, Math.min(now.dur, now.pos + Number(n.dataset.nudge))));
  });
  const goto = $<HTMLFormElement>("#sf-goto");
  const gi = $<HTMLInputElement>("#sf-goto-input");
  $("#sf-pos").addEventListener("click", () => {
    goto.hidden = false;
    gi.value = now ? fmt(now.pos) : "";
    gi.focus();
    gi.select();
  });
  $("#sf-goto-cancel").addEventListener("click", () => (goto.hidden = true));
  goto.addEventListener("submit", (e) => {
    e.preventDefault();
    const t = parseTime(gi.value);
    if (t === null || !now) return toast("Write the time as 1.02.33, 62.33 or minutes (62).");
    if (t > now.dur) return toast(`The track is ${fmt(now.dur)} long.`);
    cmd("seek", t);
    goto.hidden = true;
    paintFull();
    paintPlayer();
  });
  document.addEventListener("keydown", (e) => {
    if (fullOpen && e.key === "Escape" && $("#study-sheet").hidden) closeFull();
  });
}

const settingsOpen = () => stack[stack.length - 1] === "settings";
const voiceSheetOpen = () => !$("#study-sheet").hidden && $("#study-sheet-body").dataset.mode === "voice";

// ---- voice and version, while listening ------------------------------------------------
let pendingSwitch: { chapter: string; to: string } | null = null;

/** The player's sheet: change voice, version or kind and carry on at the same part. */
function openVoiceSheet() {
  if (!now) return;
  const body = $("#study-sheet-body");
  body.dataset.mode = "voice";
  body.setAttribute("aria-label", "Voice and version");
  const i = markAt(now.track, now.pos);
  const part = i >= 0 ? now.track.marks[i] : null;
  const pending = pendingSwitch && trackIndex.get(pendingSwitch.to)?.track;
  const chips = choiceChips(now.chapter, now.track, part?.id);
  body.innerHTML = `
    <div class="ss-title">Voice and version</div>
    <div class="vc-now"><div class="vc-now-part">${esc(part?.title || now.chapter.title)}</div>
      <div class="st-row-sub">${esc(now.track.voice)} · ${esc(trackLabel(now.track))}${part?.id ? ` · <code>${esc(part.id)}</code>` : ""}</div></div>
    ${chips}
    ${pending ? `<p class="vc-pending">Getting ${esc(pending.voice)} · ${esc(trackLabel(pending))} <span data-dl="${pending.id}"></span>: you keep listening, then it switches at the same part. <button class="linkish" data-act="voice-cancel">Cancel</button></p>` : ""}
    <p class="st-note">You carry on at the same part. This chapter keeps your pick.${part?.id && chips.includes("data-lacks") ? " Faded chips have no part " + esc(part.id) + ": they start from the nearest place." : ""}</p>
    ${now.track.voice !== cfg.voice ? `<div class="st-actions"><button class="open-btn ghost" data-act="voice-all">Use ${esc(now.track.voice)} for all chapters</button></div>` : ""}`;
  $("#study-sheet").hidden = false;
}

/** Choose `to` for its chapter; when that chapter is playing, switch now and keep the place. */
async function switchTrack(c: Chapter, to: Track) {
  const refresh = () => {
    if (voiceSheetOpen()) openVoiceSheet();
    if (stack[stack.length - 1] === "chapter" && openChapterKey === c.key) renderChapter();
    paintPlayer();
  };
  if (!now || now.chapter.key !== c.key || now.track.id === to.id) {
    // not playing this chapter: only remember the pick (while playing, play() saves it once the switch happens)
    chosen[c.key] = choiceOf(to);
    saveChosen();
    pendingSwitch = null;
    return refresh();
  }
  if (!downloads[to.id]) {
    pendingSwitch = { chapter: c.key, to: to.id };
    refresh();
    try {
      await download(to, true);
    } catch (e: any) {
      if (pendingSwitch?.to === to.id) pendingSwitch = null;
      toast(`Could not get ${to.voice}: ${e?.message || e}`);
      return refresh();
    }
    if (pendingSwitch?.to !== to.id) return; // cancelled, or another pick replaced it
    pendingSwitch = null;
    if (!now || now.chapter.key !== c.key) return refresh();
  }
  const from = now.track;
  const r = mapPosition(from, now.pos, to);
  const wasPlaying = now.playing;
  await play(to, c, r.t);
  if (!wasPlaying) cmd("toggle");
  toast(
    r.how === "part"
      ? `${to.voice} · ${trackLabel(to)}: same part`
      : r.how === "share"
        ? `${to.voice} · ${trackLabel(to)}: about the same place`
        : `${to.voice} · ${trackLabel(to)}: from the start (this part is not in it)`,
  );
  refresh();
}

// ---- Settings: one screen, seven groups --------------------------------------------------------------------------
type Group = "sync" | "reading" | "notes" | "listening" | "storage" | "code" | "help";
const GROUPS: { id: Group; title: string; sub: () => string }[] = [
  { id: "sync", title: "Sync", sub: () => [vaultConf() ? "GitHub" : "", driveConnected() ? "Google Drive" : "", pairedDevices().length ? "Wi-Fi devices" : ""].filter(Boolean).join(" · ") || "GitHub, Google Drive, Wi-Fi devices" },
  { id: "reading", title: "Reading", sub: () => "Theme, font, margins, read aloud" },
  { id: "notes", title: "Notes", sub: () => "Fonts, colours, text size" },
  { id: "listening", title: "Listening", sub: () => `Voice ${cfg.voice || "any"} · ${cfg.rate}× · downloads` },
  { id: "storage", title: "Storage", sub: () => `${mb(Object.values(downloads).reduce((n, d) => n + (d?.size || 0), 0))} of ${mb(cfg.capMB * 1e6)} for audio` },
  { id: "code", title: "Code", sub: () => `Time limit ${runLimit() / 1000} s${remoteConf() ? " · Mac runner" : ""}` },
  { id: "help", title: "Help and about", sub: () => "Guide, library status" },
];
let settingsGroup: Group | null = null;

/** Open Settings (a group, or the list of groups). */
function openSettings(group: Group | null = null) {
  settingsGroup = group;
  if (stack[stack.length - 1] !== "settings") show("settings");
  renderSettings();
}
// The handlers call openSheet() after a change: redraw whatever settings view is open.
function openSheet() {
  if (stack[stack.length - 1] === "settings") renderSettings();
}

function renderSettings() {
  const g = GROUPS.find((x) => x.id === settingsGroup);
  $("#study-settings-title").textContent = g ? g.title : "Settings";
  const body = $("#study-settings-body");
  if (!g) {
    body.innerHTML = `<div class="set-list">${GROUPS.map(
      (x) => `<button class="st-row" data-group="${x.id}"><span class="st-row-main"><span class="st-row-title">${esc(x.title)}</span><span class="st-row-sub">${esc(x.sub())}</span></span><span class="st-chev" aria-hidden="true">›</span></button>`,
    ).join("")}</div>`;
    return;
  }
  body.innerHTML = `<div class="set-group">${groupHtml(g.id)}</div>`;
  if (g.id === "sync")
    void wifiSection().then((h) => {
      const box = document.getElementById("lan-section");
      if (box) box.innerHTML = h;
    });
}

function groupHtml(id: Group): string {
  const voices = lib ? [...new Set(lib.chapters.flatMap((c) => c.tracks.map((t) => t.voice)))].sort() : [];
  if (id === "sync")
    return `${statusLine ? `<p class="set-status" data-state="${syncState().state}">${esc(statusLine)}</p>` : ""}
    <h3 class="set-h">Notes from git</h3>
    <input class="st-input" id="vault-repo" placeholder="owner/repository" value="${esc(vaultConf()?.repo || suggestedRepo()?.repo || "")}" autocomplete="off" spellcheck="false" aria-label="Repository">
    <input class="st-input" id="vault-branch" placeholder="branch" value="${esc(vaultConf()?.branch || "main")}" autocomplete="off" spellcheck="false" aria-label="Branch">
    <input class="st-input" id="vault-token" type="password" placeholder="${vaultConf() ? "token saved. Paste a new one to replace it" : "GitHub token (Contents: read and write)"}" autocomplete="off" aria-label="GitHub token">
    <div class="st-actions">
      <button class="open-btn" data-act="vault-save">Save and sync</button>
      ${vaultConf() ? `<button class="open-btn ghost" data-act="vault-forget">Forget repository</button>` : ""}
    </div>
    <h3 class="set-h">Editing notes</h3>
    <label class="st-check"><input type="checkbox" data-act="edit-toggle" ${editOn() ? "checked" : ""} ${vaultConf() ? "" : "disabled"}> Edit notes in Reader, on all your devices</label>
    <label class="st-check"><input type="checkbox" data-act="pull-toggle" ${pullOnly() ? "checked" : ""}> This device only pulls: it never sends note changes</label>
    ${editOn() ? `<div class="st-mode"><span class="st-mode-label" id="mode-open-l">Notes open in</span><span class="bk-view" role="group" aria-labelledby="mode-open-l">${(["read", "edit"] as const).map((m) => `<button class="chip ${openMode() === m ? "on" : ""}" data-act="mode-open" data-mode="${m}" aria-pressed="${openMode() === m}">${m === "read" ? "Read" : "Edit"}</button>`).join("")}</span></div>
    <div class="st-mode"><span class="st-mode-label" id="mode-new-l">New notes open in</span><span class="bk-view" role="group" aria-labelledby="mode-new-l">${(["edit", "read"] as const).map((m) => `<button class="chip ${newMode() === m ? "on" : ""}" data-act="mode-new" data-mode="${m}" aria-pressed="${newMode() === m}">${m === "read" ? "Read" : "Edit"}</button>`).join("")}</span></div>
    <p class="st-note">Each device remembers the mode you last used for a note and opens it that way again.</p>` : ""}
    <p class="st-note">${!vaultConf() ? "Needs the notes from git (above)." : !editOn() ? "Notes are read-only. Turn editing on to get an Edit button on every note." : pullOnly() ? "This device reads notes and never changes them; the other devices can still edit." : "Each save is one commit to git. If the note changed on another device first, Reader asks which copy to keep."}</p>
    <h3 class="set-h">Progress</h3>
    <input class="st-input" id="progress-device" placeholder="device name" value="${esc(cleanDevice(deviceName()))}" autocomplete="off" spellcheck="false" aria-label="Device name">
    <label class="st-check"><input type="checkbox" data-act="progress-toggle" ${progressOn() ? "checked" : ""} ${vaultConf() ? "" : "disabled"}> Save progress to git as <code>${esc(progressFolder())}/${esc(cleanDevice(deviceName()))}.md</code></label>
    <p class="st-note">${esc(progressLine())}</p>
    ${progressOn() ? `<div class="st-actions"><button class="open-btn ghost" data-act="progress-save">Save progress now</button></div>` : ""}
    <h3 class="set-h">Google Drive</h3>
    <p class="st-note">Audio, PDFs and books come from Drive. ${driveConnected() ? (hasAppDataAccess() ? "Shares git and settings with your other devices." : "Reconnect once to share git and settings with your other devices.") : ""}</p>
    <div class="st-actions">
      <button class="open-btn" data-act="refresh">${vaultConf() ? "Sync now" : "Reload library from Drive"}</button>
      <button class="open-btn ghost" data-act="connect">${driveConnected() ? "Reconnect Drive" : "Connect Drive"}</button>
      <button class="open-btn ghost" data-act="book-sync">Book sync</button>
    </div>
    <div id="lan-section"></div>`;
  if (id === "reading")
    return `<p class="st-note">How books look while you read them: theme, font, size, margins, page or scroll, read aloud.</p>
    <div class="st-actions"><button class="open-btn" data-act="reading-settings">Open reading settings</button></div>`;
  if (id === "notes")
    return `
    <div class="nl-set"><span>Text</span><div class="chip-row st-wrap">${NOTE_FONTS.map((f) => `<button class="chip ${noteLook().font === f.key ? "on" : ""}" data-notefont="${esc(f.key)}" style="font-family:${esc(f.stack)}">${esc(f.label)}</button>`).join("")}</div></div>
    <div class="nl-set"><span>Code</span><div class="chip-row st-wrap">${CODE_FONTS.map((f) => `<button class="chip ${noteLook().code === f.key ? "on" : ""}" data-codefont="${esc(f.key)}">${esc(f.label)}</button>`).join("")}</div></div>
    <div class="nl-set"><span>Colours</span><div class="chip-row st-wrap">${SCHEMES.map((x) => `<button class="chip nl-swatch" data-scheme="${x.id}" data-sw="${x.id}" ${noteLook().scheme === x.id ? 'aria-pressed="true"' : ""}>${esc(x.label)}</button>`).join("")}</div></div>
    <div class="nl-set"><span>Size</span><div class="chip-row"><button class="chip" data-notesize="-1" aria-label="Smaller text">A−</button><span class="nl-size">${noteLook().size}px</span><button class="chip" data-notesize="1" aria-label="Larger text">A+</button></div></div>`;
  if (id === "listening")
    return `
    <h3 class="set-h">Preferred voice</h3>
    <div class="chip-row st-wrap">${voices.map((v) => `<button class="chip ${v === cfg.voice ? "on" : ""}" data-setvoice="${esc(v)}">${esc(v)}</button>`).join("") || `<span class="st-note">No audio in the library yet.</span>`}</div>
    <h3 class="set-h">Downloads</h3>
    <label class="st-label">Keep ready: current chapter + next <b>${cfg.keepAhead}</b></label>
    <input type="range" min="0" max="6" value="${cfg.keepAhead}" data-set="keepAhead" aria-label="Chapters to keep ready">
    <label class="st-check"><input type="checkbox" data-set="autoDownload" ${cfg.autoDownload ? "checked" : ""}> Download automatically</label>
    <label class="st-check"><input type="checkbox" data-set="wifiOnly" ${cfg.wifiOnly ? "checked" : ""}> Only on Wi-Fi</label>`;
  if (id === "storage")
    return `
    <label class="st-label">Space for audio: <b>${mb(cfg.capMB * 1e6)}</b></label>
    <input type="range" min="256" max="16384" step="256" value="${cfg.capMB}" data-set="capMB" aria-label="Space for audio">
    <label class="st-label">Remove finished or untouched files after <b>${cfg.evictDays}</b> days</label>
    <input type="range" min="1" max="60" value="${cfg.evictDays}" data-set="evictDays" aria-label="Days before cleanup">
    <h3 class="set-h">Audio ${esc(hereName())}</h3>
    ${downloadsHtml()}`;
  if (id === "code")
    return `
    <h3 class="set-h">Time limit per run</h3>
    <p class="st-note">Python and JavaScript run on this device.</p>
    <div class="chip-row st-wrap">${[5, 10, 30].map((n) => `<button class="chip ${runLimit() === n * 1000 ? "on" : ""}" data-runlimit="${n}">${n} s</button>`).join("")}</div>
    <h3 class="set-h">Mac runner</h3>
    <p class="st-note">Java and Rust run on the Mac runner (same Wi-Fi). Start it with a token, see the practice README.</p>
    <input class="st-input" id="runner-url" placeholder="http://<Mac address>:8778" value="${esc(remoteConf()?.url || "")}" autocomplete="off" spellcheck="false" aria-label="Mac runner address">
    <input class="st-input" id="runner-token" type="password" placeholder="${remoteConf() ? "token saved. Paste a new one to replace it" : "runner token"}" autocomplete="off" aria-label="Mac runner token">
    <div class="st-actions"><button class="open-btn ghost" data-act="runner-test">Save and test</button>${remoteConf() ? `<button class="open-btn ghost" data-act="runner-forget">Forget runner</button>` : ""}</div>`;
  return `
    <p class="st-note">Reader ${APP_VERSION}${isWebApp() ? ` · web app, build ${esc(BUILD_ID)}` : ""}</p>
    <p class="st-note">${lib ? `${lib.version === 2 ? "Synced" : "Library built"} ${new Date(lib.built * 1000).toLocaleString()} · ${lib.chapters.length} chapters · ${lib.notes.length} notes` : "No library loaded."}</p>
    <div class="st-actions">
      <button class="open-btn" data-act="open-help">Open the guide</button>
      <label class="open-btn ghost">Load library file…<input type="file" accept=".gz,.json" data-act="file" hidden></label>
    </div>`;
}

// ---- events ---------------------------------------------------------------------------
async function connect() {
  try {
    await driveConnect();
    void syncShared();
    void syncTests();
    statusLine = await refreshLibrary(true);
    await applySources();
  } catch (e: any) {
    statusLine = e?.message || String(e);
  }
  $("#study-sheet").hidden = true;
  renderHome();
}

// ---- skip parts of notes (src/noteSkip.ts) ----------------------------------------------------------------------
function paintSkipChip() {
  const n = skipSettings().kinds.length;
  const b = $("#study-note-skip");
  b.textContent = n ? `Skip · ${n}` : "Skip";
  b.classList.toggle("on", n > 0);
}
function closeSkipPanel() {
  $("#study-note-skips").hidden = true;
  $("#study-note-skip").setAttribute("aria-expanded", "false");
}
function renderSkipPanel() {
  const s = skipSettings();
  const on = new Set(s.kinds);
  const counts = skipCounts($("#study-note-body"));
  const same = (a: SkipKind[]) => a.length === on.size && a.every((k) => on.has(k));
  let h = `<h4>Presets</h4><div class="sk-presets">${SKIP_PRESETS.map((p) => `<button type="button" class="chip ${same(p.kinds) ? "on" : ""}" data-skippreset="${p.id}">${esc(p.label)}</button>`).join("")}</div>`;
  let group = "";
  for (const k of SKIP_KINDS) {
    if (k.group !== group) h += `<h4>${esc((group = k.group))}</h4>`;
    const c = counts[k.id];
    h += `<label class="sk-row"><input type="checkbox" data-skip="${k.id}" ${on.has(k.id) ? "checked" : ""}><span><b>${k.id === "answers" ? "Hide" : "Skip"} ${esc(k.label.replace(/ \(tap to see\)$/, ""))}</b><small>${esc(k.hint)}</small></span><span class="sk-n">${c ? `${c} here` : "none here"}</span></label>`;
  }
  h += `<h4>Display</h4><label class="sk-row"><input type="checkbox" data-skipmarks ${s.marks ? "checked" : ""}><span><b>Show a line where a part is skipped</b><small>tap the line to read that part</small></span></label>`;
  h += `<p class="st-note">Applies to every note, on all your devices. Going to a subtopic, a link or the audio's place opens a skipped part.</p>`;
  $("#study-note-skips").innerHTML = h;
}
function toggleSkipPanel() {
  const p = $("#study-note-skips");
  if (!p.hidden) return closeSkipPanel();
  $("#study-note-toc").hidden = true;
  $("#study-note-outline").setAttribute("aria-expanded", "false");
  renderSkipPanel();
  p.hidden = false;
  $("#study-note-skip").setAttribute("aria-expanded", "true");
  (p.querySelector("input, button") as HTMLElement | null)?.focus();
}
function refreshSkips() {
  const body = document.getElementById("study-note-body");
  if (body && noteOpen) applySkips(body);
  if (document.getElementById("study-note-skip")) paintSkipChip();
  const p = document.getElementById("study-note-skips");
  if (p && !p.hidden) renderSkipPanel();
}
function onSkipChange(e: Event) {
  const t = e.target as HTMLInputElement;
  const s = skipSettings();
  if (t.dataset.skip) {
    const k = t.dataset.skip as SkipKind;
    setSkipSettings({ kinds: t.checked ? [...new Set([...s.kinds, k])] : s.kinds.filter((x) => x !== k) });
  } else if (t.dataset.skipmarks !== undefined) setSkipSettings({ marks: t.checked });
  else return;
  refreshSkips();
  void syncShared();
}
function onSkipClick(t: HTMLElement): boolean {
  const pre = t.closest<HTMLElement>("[data-skippreset]");
  if (pre) {
    const p = SKIP_PRESETS.find((x) => x.id === pre.dataset.skippreset);
    if (p) setSkipSettings({ kinds: p.kinds }), refreshSkips(), void syncShared();
    return true;
  }
  const body = document.getElementById("study-note-body");
  return !!body && body.contains(t) && skipTap(body, t);
}

async function onClick(e: MouseEvent) {
  if (onTestClick(e.target as HTMLElement)) return;
  if (onSkipClick(e.target as HTMLElement)) return;
  const el = (e.target as HTMLElement).closest<HTMLElement>(
    "[data-group],[data-section],[data-view],[data-practice-folder],[data-act],[data-notefont],[data-codefont],[data-scheme],[data-notesize],[data-outline],[data-problem],[data-runlang],[data-runlimit],[data-tick],[data-plan-block],[data-area],[data-review],[data-grade],.mmd,[data-chapter],[data-bundle],[data-bview],[data-odds],[data-note],[data-page],[data-folder],[data-play],[data-get],[data-rm],[data-seek],[data-sidnote],[data-pick],[data-upnext],[data-setvoice],a.wl",
  );
  if (!el) return;
  const d = el.dataset;
  if (d.group) return openSettings(d.group as Group);
  if (d.section) {
    // a card or button that leads to another section (and a view in it)
    if (d.view) localStorage.setItem(`study:view:${d.section}`, d.view);
    return goTab(d.section as Section);
  }
  if (d.odds) return oddsClick(d.odds, d.v || "");
  if (d.view) {
    tab = d.view as View;
    localStorage.setItem(`study:view:${section}`, tab);
    $<HTMLInputElement>("#study-q").value = "";
    return renderHome();
  }
  if (d.practiceFolder) return openProblems(d.practiceFolder, problems.filter((p) => (p.folder || "Other") === d.practiceFolder));
  if (d.act === "open-book" && d.book) return void window.dispatchEvent(new CustomEvent("reader-open-book", { detail: d.book }));
  if (d.act === "reading-settings" || d.act === "book-sync" || d.act === "open-help")
    return void window.dispatchEvent(new CustomEvent("reader-ui", { detail: d.act }));
  if (el.matches("a.wl")) {
    e.preventDefault();
    if (!d.note && d.h) {
      const t = revealFor($("#study-note-body"), findHeading($("#study-note-body"), d.h));
      t?.scrollIntoView({ block: "start" });
      if (t) flash(t);
    } else openNote(d.note!, { heading: d.h || undefined });
    return;
  }
  if (d.sidnote !== undefined) {
    e.stopPropagation();
    if (d.sidnote) openNote(d.sidnote, { sid: d.sid });
    return;
  }
  if (el.classList.contains("mmd")) return openDiagram(el);
  if (d.area !== undefined) {
    area = d.area;
    localStorage.setItem("study:area", area);
    notesFolder = as_folder(area);
    return renderHome();
  }
  if (d.review) return startReview(d.review === "*" ? cardsInArea() : cardsInArea().filter((c) => c.deck === d.review), d.review === "*" ? "Review" : DECK_NAME(d.review));
  if (d.grade) return gradeCard(d.grade as Grade);
  if (d.tick) return toggleTick(d.tick);
  if (d.planBlock) {
    if (openBlocks.has(d.planBlock)) openBlocks.delete(d.planBlock);
    else openBlocks.add(d.planBlock);
    return redrawKeepingFocus(`[data-plan-block="${d.planBlock}"]`);
  }
  if (d.act === "progress-save") {
    const msg = await saveProgress(true);
    toast(msg);
    if (settingsOpen()) openSheet();
    return renderHome();
  }
  if (d.act === "reveal") {
    revealed = true;
    return renderReview();
  }
  if (d.act === "review-close") return void studyBack();
  if (d.act === "note-practice" && noteOpen) return openProblems(noteOpen.title, problemsNote.get(noteOpen.path) || []);
  if (d.problem) return openProblem(d.problem);
  if (d.runlang && problemOpen) {
    runLang = d.runlang as RunLang;
    localStorage.setItem("practice:lang", runLang);
    if (runLang === "python") warmPython().catch(() => {});
    await paintRunner(problemOpen);
    return document.querySelector<HTMLElement>(`[data-runlang="${runLang}"]`)?.focus();
  }
  if (d.act === "run-code") return void runCode();
  if (d.act === "code-reset" && problemOpen) {
    localStorage.removeItem(draftKey(problemOpen.id, runLang));
    setEditorCode(startCode(problemOpen, runLang));
    return toast("Code reset");
  }
  if (d.act === "code-solution" && problemOpen) {
    const sols = problemOpen.solutions.filter((s) => s.lang === runLang);
    if (!sols.length) return;
    const cur = editorCode();
    const i = (sols.findIndex((s) => s.code === cur) + 1) % sols.length; // each press loads the next one
    setEditorCode(sols[i].code);
    return toast(`Loaded: ${sols[i].name}`);
  }
  if (d.act === "runner-test") {
    const url = ($("#runner-url") as unknown as HTMLInputElement).value.trim();
    const token = ($("#runner-token") as unknown as HTMLInputElement).value.trim() || remoteConf()?.token || "";
    if (!/^https?:\/\/[^\s/]+(:\d+)?\/?$/.test(url) || !token) return toast("Enter the runner address (http://<Mac>:8778) and its token.");
    localStorage.setItem("practice:remote", JSON.stringify({ url, token }));
    void syncShared();
    void syncTests();
    const info = await remoteInfo({ url, token });
    toast(info.ok ? `Mac runner OK: ${(info.langs || []).join(", ")}` : info.message || "Not reachable");
    return openSheet();
  }
  if (d.act === "runner-forget") {
    localStorage.removeItem("practice:remote");
    return openSheet();
  }
  if (d.runlimit) {
    localStorage.setItem("practice:limit", d.runlimit);
    return openSheet();
  }
  if (d.act === "note-cards" && noteOpen) return startReview(cardsByNote.get(noteOpen.path) || [], noteOpen.title);
  if (d.act === "note-test" && noteOpen) return testNote(allQuestions().filter((q) => q.note === noteOpen!.path), noteOpen.title);
  if (d.act === "connect") return void connect();
  if (d.act === "books") return openBooks();
  if (d.notefont) return setNoteLook({ font: d.notefont }), openSheet();
  if (d.codefont) return setNoteLook({ code: d.codefont }), openSheet();
  if (d.scheme) return setNoteLook({ scheme: d.scheme }), openSheet();
  if (d.notesize) return setNoteLook({ size: Math.max(13, Math.min(24, noteLook().size + Number(d.notesize))) }), openSheet();
  if (d.act === "note-skip") return toggleSkipPanel();
  if (d.act === "note-edit") return void (editing ? endEdit() : startEdit());
  if (d.act === "mode-open" || d.act === "mode-new") {
    localStorage.setItem(d.act === "mode-open" ? OPEN_KEY : NEW_KEY, d.mode === "edit" ? "edit" : "read");
    void syncShared(); // the defaults are the same on all your devices
    return openSheet();
  }
  if (d.act === "new-note") return newNoteForm();
  if (d.act === "new-note-cancel") return renderHome();
  if (d.act === "edit-cancel") return endEdit(true);
  if (d.act === "edit-save") return void saveEdit();
  if (d.act === "edit-mine") return void saveEdit(true);
  if (d.act === "edit-theirs") return takeTheirs();
  if (d.act === "note-outline") {
    const toc = $("#study-note-toc");
    const btn = $("#study-note-outline");
    if (!toc.hidden) return (toc.hidden = true), btn.setAttribute("aria-expanded", "false");
    const hs = outlineOf($("#study-note-body"));
    toc.innerHTML = hs.length ? hs.map((h, i) => `<button class="nl-toc-item l${h.level}" data-outline="${i}">${esc(h.text)}</button>`).join("") : `<p class="st-note">No headings.</p>`;
    toc.hidden = false;
    btn.setAttribute("aria-expanded", "true");
    (toc.querySelector("button") as HTMLElement | null)?.focus();
    return;
  }
  if (d.outline !== undefined) {
    const h = outlineOf($("#study-note-body"))[Number(d.outline)];
    $("#study-note-toc").hidden = true;
    $("#study-note-outline").setAttribute("aria-expanded", "false");
    if (h) (h.el.scrollIntoView({ block: "start" }), flash(h.el));
    return;
  }
  if (d.act === "lan-code") {
    const out = document.getElementById("lan-code-out");
    if (out) out.innerHTML = `Pairing code: <b class="lan-code">${openPairing()}</b> · type it on the other device within 5 minutes.`;
    return;
  }
  if (d.act === "lan-fill") {
    ($("#lan-addr") as unknown as HTMLInputElement).value = d.addr || "";
    ($("#lan-pin") as unknown as HTMLInputElement).focus();
    return;
  }
  if (d.act === "lan-pair") {
    const addr = ($("#lan-addr") as unknown as HTMLInputElement).value.trim();
    const pin = ($("#lan-pin") as unknown as HTMLInputElement).value.trim();
    if (!/^[\w.-]+:\d+$/.test(addr) || !/^\d{6}$/.test(pin)) return toast("Enter the address (host:port) and the 6-digit code.");
    try {
      toast(`Paired with ${await lanPair(addr, pin)}.`);
      void wifiSync();
    } catch (err: any) {
      toast(err?.message || String(err));
    }
    return openSheet();
  }
  if (d.act === "lan-forget" && d.peer) {
    lanForget(d.peer);
    return openSheet();
  }
  if (d.act === "move-books") {
    statusLine = "Moving books in Drive…";
    renderHome();
    try {
      statusLine = await moveBooks();
    } catch (err: any) {
      statusLine = err?.message || String(err);
    }
    return renderHome();
  }
  if (d.act === "move-books-no") {
    localStorage.setItem(SETUP_MOVE, "0");
    return renderHome();
  }
  if (d.act === "vault-save") {
    const repo = ($("#vault-repo") as unknown as HTMLInputElement).value;
    const branch = ($("#vault-branch") as unknown as HTMLInputElement).value;
    const token = ($("#vault-token") as unknown as HTMLInputElement).value.trim() || vaultConf()?.token || "";
    return connectVault(repo, branch, token);
  }
  if (d.act === "git-token") {
    const g = suggestedRepo();
    if (g) void openExternal(tokenUrl(g.repo));
    return;
  }
  if (d.act === "git-connect") {
    const g = suggestedRepo();
    if (g) return connectVault(g.repo, g.branch, ($("#su-token") as unknown as HTMLInputElement).value);
    return;
  }
  if (d.act === "vault-forget") {
    await forgetVault();
    lib = null;
    await loadCachedLibrary();
    $("#study-sheet").hidden = true;
    statusLine = "Repository forgotten.";
    return renderHome();
  }
  if (d.act === "refresh") {
    statusLine = "Loading…";
    renderHome();
    try {
      statusLine = await refreshLibrary(true);
    } catch (err: any) {
      statusLine = err?.message || String(err);
    }
    $("#study-sheet").hidden = true;
    return renderHome();
  }
  if (d.act === "rules") {
    statusLine = (await runRules(true)) || "";
    return renderHome();
  }
  if (d.chapter) return openChapter(d.chapter);
  if (d.bundle) return openBundle(d.bundle);
  if (d.bview) {
    try {
      localStorage.setItem("books:view", d.bview);
    } catch {
      /* private mode */
    }
    return renderHome();
  }
  if (d.folder !== undefined && !d.note) {
    notesFolder = d.folder;
    return renderHome();
  }
  if (d.note) return openNote(d.note, { heading: d.h || undefined, sid: d.sid, find: d.find });
  if (d.page) return openPage(d.page);
  if (d.play) {
    const info = trackIndex.get(d.play);
    if (!info) return;
    // the chapter that is already loaded: pause or go on, never load it again from the start of its saved place
    if (now && now.chapter.key === info.chapter.key) {
      const toggles = el.classList.contains("st-bundle-play") || el.classList.contains("nb-play");
      if (toggles || !now.playing) {
        now.playing = !now.playing; // the icon changes at once; the player's next state report confirms it
        cmd("toggle");
        paintPlayer();
      }
      return;
    }
    await play(info.track, info.chapter).catch((err) => toast(String(err?.message || err)));
    return rerender();
  }
  if (d.get) {
    const info = trackIndex.get(d.get);
    if (info) for (const x of setOf(info.chapter.tracks, info.track)) download(x, true).catch((err) => toast(String(err?.message || err)));
    return rerender();
  }
  if (d.rm) {
    // hidden now, deleted when the Undo bar goes (getting audio back costs a download)
    const info = trackIndex.get(d.rm);
    const ids = (info ? setOf(info.chapter.tracks, info.track) : [{ id: d.rm }]).map((x) => x.id).filter((id) => downloads[id]);
    const size = ids.reduce((n, id) => n + (downloads[id]?.size || 0), 0);
    for (const id of ids) removing.add(id);
    rerender();
    undoable(`Removed ${info ? `“${info.chapter.title}”` : "audio"} from ${hereName().replace(/^on /, "")}${size ? ` · ${mb(size)} freed` : ""}`, {
      undo: () => {
        for (const id of ids) removing.delete(id);
        rerender();
      },
      commit: async () => {
        for (const id of ids) if (removing.delete(id)) await removeDownload(id);
        rerender();
      },
    });
    return;
  }
  if (d.seek) {
    const t = Number(d.t);
    if (now?.track.id === d.seek) cmd("seek", t);
    else {
      const info = trackIndex.get(d.seek);
      if (info) await play(info.track, info.chapter, t).catch((err) => toast(String(err?.message || err)));
    }
    return;
  }
  if (d.pick) {
    const info = trackIndex.get(d.pick);
    if (info) await switchTrack(info.chapter, info.track);
    return;
  }
  if (d.act === "voice-cancel") {
    pendingSwitch = null;
    return openVoiceSheet();
  }
  if (d.act === "voice-all" && now) {
    cfg.voice = now.track.voice;
    saveCfg();
    void runRules();
    toast(`${cfg.voice} is now your voice for all chapters.`);
    return openVoiceSheet();
  }
  if (d.upnext) {
    const i = st.upNext.indexOf(d.upnext);
    if (i >= 0) st.upNext.splice(i, 1);
    else st.upNext.push(d.upnext);
    saveSt();
    void runRules();
    return renderChapter();
  }
  if (d.setvoice) {
    cfg.voice = d.setvoice;
    saveCfg();
    openSheet();
    void runRules();
  }
}

function as_folder(a: string): string {
  return areas().find((x) => x.id === a)?.folder || "";
}

// Keys for the review screen (keyboard, TV remote): space/enter shows the answer, 1–4 grade.
function onKey(e: KeyboardEvent) {
  if (stack[stack.length - 1] === "quiz") {
    if (onTestKey(e)) e.preventDefault();
    return;
  }
  if (stack[stack.length - 1] !== "review" || e.target instanceof HTMLInputElement) return;
  if (!revealed && (e.key === " " || e.key === "Enter")) {
    e.preventDefault();
    revealed = true;
    renderReview();
  } else if (revealed && /^[1-4]$/.test(e.key)) {
    e.preventDefault();
    gradeCard((["again", "hard", "good", "easy"] as Grade[])[+e.key - 1]);
  }
}

// ---- Keyboard shortcuts (the Mac; any keyboard): ⌘1–5 sections, ⌘, Settings, ⌘F search, Space play/pause --------
const TAB_KEYS: Tab[] = ["today", "library", "review"];
const typing = (t: EventTarget | null) =>
  t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || (t instanceof HTMLElement && t.isContentEditable);
function onShortcut(e: KeyboardEvent) {
  const mod = e.metaKey || e.ctrlKey;
  if (mod && !e.shiftKey && !e.altKey && /^[1-3]$/.test(e.key)) {
    e.preventDefault();
    goTab(TAB_KEYS[+e.key - 1]);
  } else if (mod && e.key === ",") {
    e.preventDefault();
    goTab("settings");
  } else if (mod && (e.key === "f" || e.key === "F") && !e.shiftKey) {
    e.preventDefault();
    if (isReading()) document.getElementById("btn-search")?.click();
    else {
      if (document.body.dataset.tab === "settings") goTab("today");
      const q = $<HTMLInputElement>("#study-q");
      q.focus();
      q.select();
    }
  } else if (e.key === " " && !mod && !typing(e.target) && !isReading() && now && !["review", "quiz"].includes(stack[stack.length - 1])) {
    e.preventDefault();
    cmd("toggle");
  }
}

export function initStudy() {
  applyNoteLook();
  initTests({
    all: testPool,
    esc,
    show: () => show("quiz"),
    close: () => (studyBack(), void syncTests()),
    openNote: (path, heading, sid) => openNote(path, { heading: heading || undefined, sid }),
    toast,
  });
  window.addEventListener("keydown", onKey);
  window.addEventListener("keydown", onShortcut);
  const root = $("#study-root");
  root.addEventListener("click", (e) => void onClick(e as MouseEvent));
  $("#study-note-skips").addEventListener("change", onSkipChange);
  root.addEventListener("change", async (e) => {
    const inp = e.target as HTMLInputElement;
    if (inp.dataset.oddsSubject !== undefined) return oddsClick("subj", inp.value);
    if (inp.dataset.act === "file" && inp.files?.[0]) {
      try {
        await loadLibraryFile(inp.files[0]);
        statusLine = "Library loaded from file.";
      } catch (err: any) {
        statusLine = err?.message || String(err);
      }
      $("#study-sheet").hidden = true;
      renderHome();
      return;
    }
    if (inp.dataset.act === "edit-toggle" || inp.dataset.act === "pull-toggle") {
      localStorage.setItem(inp.dataset.act === "edit-toggle" ? EDIT_KEY : PULL_KEY, inp.checked ? "1" : "0");
      if (inp.dataset.act === "edit-toggle") void syncShared(); // the other devices follow; pull-only stays on this device
      paintEditChip();
      openSheet();
      return;
    }
    if (inp.dataset.act === "progress-toggle") {
      localStorage.setItem("progress:write", inp.checked ? "1" : "0");
      if (inp.checked) {
        const msg = await saveProgress(true);
        toast(msg);
      }
      openSheet();
      return;
    }
    if (inp.id === "progress-device") {
      const name = cleanDevice(inp.value);
      if (name !== cleanDevice(deviceName())) {
        setDeviceName(name);
        localStorage.removeItem("progress:last"); // new file name: write it next time
        localStorage.removeItem("progress:savedAt");
      }
      openSheet();
      return;
    }
    const k = inp.dataset.set as keyof StudySettings | undefined;
    if (!k) return;
    (cfg as any)[k] = inp.type === "checkbox" ? inp.checked : Number(inp.value);
    saveCfg();
    openSheet();
    void runRules();
  });
  root.addEventListener("submit", (e) => {
    if (onTestSubmit(e.target as HTMLFormElement)) e.preventDefault();
  });
  root.addEventListener("input", (e) => {
    onTestInput(e.target as HTMLElement);
    const inp = e.target as HTMLInputElement;
    const k = inp.dataset.set;
    if (k && inp.type === "range") {
      const lbl = inp.previousElementSibling?.querySelector("b");
      const v = Number(inp.value);
      if (lbl) lbl.textContent = k === "capMB" ? mb(v * 1e6) : String(v);
    }
  });
  for (const b of document.querySelectorAll<HTMLElement>("#study-tabs button"))
    b.addEventListener("click", () => {
      tab = b.dataset.tab as typeof tab;
      localStorage.setItem("study:tab", tab);
      $<HTMLInputElement>("#study-q").value = "";
      renderHome();
    });
  let qt = 0;
  $("#study-q").addEventListener("input", () => {
    clearTimeout(qt);
    qt = window.setTimeout(renderHome, 200);
  });
  window.addEventListener("message", onPageMessage);
  window.addEventListener("reader-shelves-changed", () => void syncShared()); // a Drive library added or removed
  window.addEventListener("reader-bundles-changed", () => void syncShared()); // a book bundle changed in the app
  window.addEventListener("reader-books-focus", () => {
    notesFolder = "";
    $<HTMLInputElement>("#study-q").value = "";
    setTimeout(() => document.querySelector(".bk-head")?.scrollIntoView({ block: "start" }), 300);
  });
  $("#study-q").addEventListener("keydown", (e) => {
    if ((e as KeyboardEvent).key === "Enter" && lib && openExactId($<HTMLInputElement>("#study-q").value)) e.preventDefault();
  });
  for (const id of ["#study-back", "#study-chapter-back", "#study-note-back", "#study-page-back", "#study-review-back", "#study-quiz-back", "#study-problems-back", "#study-problem-back"])
    $(id).addEventListener("click", () => studyBack());
  $("#study-gear").addEventListener("click", () => goTab("settings"));
  $("#study-sync").addEventListener("click", () => openSettings("sync"));
  $("#study-settings-back").addEventListener("click", () => (settingsGroup ? openSettings(null) : goTab("today")));
  $("#study-sheet").addEventListener("click", (e) => {
    if (e.target === $("#study-sheet")) $("#study-sheet").hidden = true;
  });
  $("#study-follow").addEventListener("click", () => {
    follow = !follow;
    lastFollowed = "";
    paintFollow();
    followAudio();
  });

  // mini player
  $("#sp-play").addEventListener("click", () => cmd("toggle"));
  $("#sp-back").addEventListener("click", () => cmd("skip", -30));
  $("#sp-fwd").addEventListener("click", () => cmd("skip", 30));
  $("#sp-prev").addEventListener("click", () => jumpMark(-1));
  $("#sp-next").addEventListener("click", () => jumpMark(1));
  $("#sp-voice").addEventListener("click", openVoiceSheet);
  $("#sp-rate").addEventListener("click", () => {
    const rates = [0.75, 1, 1.25, 1.5, 1.75, 2];
    cfg.rate = rates[(rates.indexOf(cfg.rate) + 1) % rates.length] || 1;
    saveCfg();
    cmd("rate", cfg.rate);
    paintPlayer();
  });
  $("#sp-note").addEventListener("click", () => {
    if (!now) return;
    if (!stack.length) {
      void openStudy();
    }
    const i = markAt(now.track, now.pos);
    const sid = i >= 0 ? now.track.marks[i].id : undefined;
    if (now.chapter.note) openNote(now.chapter.note, { sid, heading: now.chapter.heading || undefined });
    else openChapter(now.chapter.key);
  });
  $("#sp-info").addEventListener("click", openFull);
  initFull();
  const seek = $<HTMLInputElement>("#sp-seek");
  seek.addEventListener("input", () => {
    seeking = true;
    $("#sp-time").textContent = `${fmt(Number(seek.value))} / ${fmt(now?.dur || 0)}`;
  });
  seek.addEventListener("change", () => {
    seeking = false;
    cmd("seek", Number(seek.value));
  });

  // keep positions + rules fresh when the app comes back
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      mergeNativePositions();
      void reconcileDownloads().then(rerender);
    } else {
      savePos();
      if (progressOn()) void saveProgress(); // also book reading; no commit when nothing changed
    }
  });
  window.addEventListener("pagehide", () => savePos());

  // Android: the native player may already be playing (e.g. started from the car)
  void loadCachedLibrary().then(async () => {
    void startWifiSync().then(scheduleWifiSync);
    mergeNativePositions();
    await reconcileDownloads();
    pushCatalog();
    if (isNative()) {
      try {
        const s = N().studyCurrent?.();
        if (s) window.dispatchEvent(new CustomEvent("study-state", { detail: s }));
      } catch {
        /* ignore */
      }
    }
    // dev only: ?studyLib=<url> loads a library file served by Vite
    const dev = (import.meta as any).env?.DEV;
    const libUrl = dev ? new URLSearchParams(location.search).get("studyLib") : null;
    if (libUrl) {
      const r = await fetch(libUrl);
      const l = parseLibrary(new Uint8Array(await r.arrayBuffer()));
      await storeLibrary(l, { modifiedTime: "dev" });
    }
    if (localStorage.getItem("study:open")) void openStudy();
  });
}

// For tests / the console.
(window as any).__study = { pageErrors, openPage, planDownloads, wantedChapters, pickTrack, saveProgress, get lib() { return lib; }, get plans() { return plans; }, get problems() { return problems; }, get problemsNote() { return problemsNote; }, get problemOpen() { return problemOpen; } };
