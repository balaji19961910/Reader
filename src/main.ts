import { makeBook } from "./foliate-js/view.js"; // also registers <foliate-view>
import { icon } from "./icons";
import { KIND_ICON, devicesWith, elsewhere, onInventories } from "./devices";
import { setBookImporter } from "./lan";
import { undoable } from "./undo";
import { bundleById, bundleOfFile, bundles, bundleSummary, bundleWith, memberLabel, onBundlesChange, removeFromBundle, type Bundle } from "./bundles";
import { driveDownload, driveListTree } from "./gdrive";
import { addShelf, downloadShelfItem, isConfigShelf, onShelfChange, removeShelf, rescanShelf, shelfFolders, shelfItems, shelfState } from "./driveShelf";
import { driveConnected as shelfDriveOn } from "./gdrive";
import { addFolder, foldersAvailable, labelOf, localItems, localSources, onLocalChange, readAll, removeFolder, rescan } from "./localSources";
import { Overlayer } from "./foliate-js/overlayer.js";
import { unzipSync, zipSync, strFromU8, strToU8 } from "fflate";
import { fontFaceCSS, familyFor, isBundled } from "./fonts";
import { APP_VERSION, APP_BUILD_DATE, RELEASE_NOTES } from "./version";
import {
  Annotation,
  BookRecord,
  Bookmark,
  HighlightStyle,
  Settings,
  deleteAudio,
  deleteBook,
  getAudioBlob,
  getAudioMap,
  getAudioTracks,
  getBook,
  setAudioMap,
  getFolders,
  getLastOpened,
  listBooks,
  saveFolders,
  loadAudioPos,
  loadAudioContinuous,
  saveAudioContinuous,
  loadSettings,
  saveAudioPos,
  saveBook,
  saveSettings,
  setAudioBlob,
  setAudioTracks,
  setLastOpened,
  swapAudio,
} from "./db";
import { applyPendingState, exportBackup, importBackup } from "./sync";
import {
  activeProvider,
  allProviders,
  ensureBookData,
  evictOldBooks,
  fullSync,
  isCloudSynced,
  isSyncing,
  lastSynced,
  loadSyncSettings,
  markDirty,
  removeBookFromCloud,
  saveSyncSettings,
  setCloudSynced,
  setLibraryChangedHandler,
  setSyncProgressHandler,
  syncLibrary,
  syncOnFocus,
  type SyncItem,
} from "./cloud";
import { registerGoogleDrive } from "./gdrive";
import { closeSections, initStudy, openSection, studyBack } from "./study";
import { closeBooks, initNav, isReading, navBack, openBooks, setReading } from "./nav";
import { BUILD_ID, initWebApp, isWebApp } from "./webApp";
void initWebApp();
import {
  destroyCode,
  getCode,
  isTextFile,
  mountCode,
  renderInto,
  viewKind,
  type ViewKind,
} from "./codeview";
import {
  desktopAvailable,
  getPendingFiles,
  onFocusChange,
  onMediaKey,
  onOpenFile,
  platform,
  readFileBytes,
  setAlwaysOnTop,
  setMediaKeys,
  setWindowOpacity,
} from "./desktop";

// foliate-js is plain JS; treat the view/book as `any`.
type AnyView = any;

const ACCENT = "#3b82f6";
const THEME_COLORS: Record<Settings["theme"], { bg: string; color: string }> = {
  light: { bg: "#ffffff", color: "#1a1a1a" },
  paper: { bg: "#f6f0e3", color: "#43403a" }, // warm off-white, low glare
  sepia: { bg: "#f4ecd8", color: "#5b4636" },
  gray: { bg: "#dcdcdc", color: "#2c2c2c" }, // soft gray, low contrast
  dark: { bg: "#1e1e1e", color: "#cfcfcf" },
  nord: { bg: "#2e3440", color: "#d8dee9" }, // cool blue-gray dark
  solarizeddark: { bg: "#002b36", color: "#abb8b8" },
  black: { bg: "#000000", color: "#b8b8b8" }, // OLED
  solarizedlight: { bg: "#fdf6e3", color: "#3d4f55" },
  mint: { bg: "#eef6f0", color: "#25332a" },
  rose: { bg: "#fbf1f2", color: "#4a3438" },
  dusk: { bg: "#26221e", color: "#e0d6c8" },
  midnight: { bg: "#0f172a", color: "#cbd5e1" },
  ocean: { bg: "#0c2a30", color: "#cfe3e6" },
};

// ---- DOM ----
const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;
const viewer = $("#viewer");
const bookTitleEl = $("#book-title");
const progressLabel = $("#progress-label");
const libraryEl = $("#library");
const settingsEl = $("#settings");
const scrim = $("#scrim");
const bookGrid = $("#book-grid");
const emptyHint = $("#empty-hint");
const fileInput = $<HTMLInputElement>("#file-input");
const tocEl = $("#toc");
const tocList = $("#toc-list");
const searchEl = $("#search");
const detailsEl = $("#details");
const helpEl = $("#help");
const codeviewEl = $("#codeview");
const PLATFORM = platform();

// ---- State ----
let settings: Settings = loadSettings();
let view: AnyView = null;
let currentId: string | null = null;

// ---------------------------------------------------------------------------
// Position (synchronous localStorage = reliable across refresh/close)
// ---------------------------------------------------------------------------

const posKey = (id: string) => `pos:${id}`;
const savePos = (id: string, cfi: string) => localStorage.setItem(posKey(id), cfi);
const loadPos = (id: string): string | undefined =>
  localStorage.getItem(posKey(id)) || undefined;

// Store the exact current location synchronously — called on every relocate and
// right before the page is hidden/unloaded so a refresh never loses the spot.
function captureNow() {
  if (!view || !currentId) return;
  try {
    const cfi = view.lastLocation?.cfi;
    if (cfi) savePos(currentId, cfi);
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------------------
// Desktop window features (float on top + focus-based opacity)
// ---------------------------------------------------------------------------

let windowFocused = true;

function effectiveOpacity(): number {
  return windowFocused ? settings.opacityActive : settings.opacityInactive;
}

function applyFloat() {
  setAlwaysOnTop(settings.floatOnTop);
  $("#btn-float").classList.toggle("on", settings.floatOnTop);
}

function applyOpacity() {
  setWindowOpacity(effectiveOpacity());
}

// Tell the Android side whether to grab the volume keys. While read-aloud is
// active we release them so the hardware keys control the speech volume.
function applyVolumeNative() {
  const enabled = settings.volumeButtons && !ttsActive;
  try {
    (window as any).ReaderNative?.setVolumePaging?.(enabled);
  } catch {
    /* not on Android */
  }
}

// ---------------------------------------------------------------------------
// Keep screen awake (prevents the OS from auto-dimming/sleeping while reading)
// ---------------------------------------------------------------------------

let wakeLock: any = null;

async function acquireWake() {
  if (!settings.keepAwake || !currentId) return;
  try {
    if ("wakeLock" in navigator && !wakeLock) {
      wakeLock = await (navigator as any).wakeLock.request("screen");
      wakeLock.addEventListener?.("release", () => {
        wakeLock = null;
      });
    }
  } catch {
    /* unsupported or denied */
  }
}

async function releaseWake() {
  try {
    await wakeLock?.release();
  } catch {
    /* ignore */
  }
  wakeLock = null;
}

function applyWake() {
  if (settings.keepAwake) acquireWake();
  else releaseWake();
}

// Re-apply all runtime effects after a settings change / on boot.
function applyDesktopFeatures() {
  applyFloat();
  applyOpacity();
  applyVolumeNative();
  applyWake();
  setMediaKeys(settings.mediaKeys);
}

// ---------------------------------------------------------------------------
// Immersive chrome (auto-hide top/bottom bars)
// ---------------------------------------------------------------------------

let chromeTimer: number | undefined;

function applyChromeMode() {
  // in immersive mode the bars float over the content (no reflow on hide/show)
  document.body.classList.toggle("immersive", settings.immersive);
  document.body.classList.toggle("always-header", settings.alwaysHeader);
  if (!settings.immersive) {
    document.body.classList.remove("chrome-hidden");
    window.clearTimeout(chromeTimer);
  } else {
    scheduleHideChrome();
  }
}

function showChrome() {
  document.body.classList.remove("chrome-hidden");
  scheduleHideChrome();
}

function scheduleHideChrome() {
  window.clearTimeout(chromeTimer);
  if (settings.immersive && currentId) {
    chromeTimer = window.setTimeout(() => {
      document.body.classList.add("chrome-hidden");
    }, 2500);
  }
}

function toggleChrome() {
  if (document.body.classList.contains("chrome-hidden")) showChrome();
  else if (settings.immersive) document.body.classList.add("chrome-hidden");
}

// ---------------------------------------------------------------------------
// Table of contents
// ---------------------------------------------------------------------------

function buildTOC() {
  tocList.innerHTML = "";
  const toc = view?.book?.toc;
  if (!toc || !toc.length) {
    tocList.innerHTML = `<p class="hint">No chapters.</p>`;
    return;
  }
  const render = (items: any[], depth: number) => {
    for (const item of items) {
      const a = document.createElement("button");
      a.className = "toc-item";
      a.style.paddingLeft = 12 + depth * 16 + "px";
      a.textContent = item.label?.trim() || "–";
      a.addEventListener("click", () => {
        if (item.href) view?.goTo(item.href).catch(() => {});
        closeOverlays();
      });
      tocList.appendChild(a);
      if (item.subitems?.length) render(item.subitems, depth + 1);
    }
  };
  render(toc, 0);
}

// ---------------------------------------------------------------------------
// Bookmarks, highlights & notes
// ---------------------------------------------------------------------------

let bookmarks: Bookmark[] = [];
let annotations: Annotation[] = [];
let selIndex = -1;
let selRange: Range | null = null;
let selText = "";

const uid = () => Math.random().toString(36).slice(2) + Date.now().toString(36);

async function saveMarks() {
  if (!currentId) return;
  const rec = await getBook(currentId);
  if (!rec) return;
  rec.bookmarks = bookmarks;
  rec.annotations = annotations;
  await saveBook(rec);
  markDirty();
}

// Re-draw stored highlights (called when a section's overlay is created).
function redrawAnnotations() {
  for (const a of annotations) {
    try {
      view?.addAnnotation({ value: a.cfi, color: a.color });
    } catch {
      /* section not currently rendered */
    }
  }
}

// Wire foliate's annotation events (called per opened book).
function setupAnnotations() {
  view.addEventListener("draw-annotation", (e: any) => {
    const { draw, annotation } = e.detail;
    draw(Overlayer.highlight, { color: annotation.color });
  });
  view.addEventListener("create-overlay", () => redrawAnnotations());
  view.addEventListener("show-annotation", (e: any) => {
    const a = annotations.find((x) => x.cfi === e.detail.value);
    if (a?.note) alert(a.note);
  });
}

// ---- selection popup ----
function hideSelPopup() {
  $("#sel-popup").hidden = true;
  selRange = null;
}

function onSelection(index: number, doc: Document) {
  const sel = doc.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount || !sel.toString().trim()) {
    hideSelPopup();
    return;
  }
  selIndex = index;
  selRange = sel.getRangeAt(0);
  selText = sel.toString();
  const iframe = doc.defaultView?.frameElement as HTMLElement | null;
  const ir = iframe?.getBoundingClientRect();
  const rr = selRange.getBoundingClientRect();
  const popup = $("#sel-popup");
  popup.hidden = false;
  const cx = (ir?.left ?? 0) + rr.left + rr.width / 2;
  const top = (ir?.top ?? 0) + rr.top;
  popup.style.left =
    Math.max(8, Math.min(window.innerWidth - 8 - popup.offsetWidth, cx - popup.offsetWidth / 2)) +
    "px";
  popup.style.top = Math.max(8, top - popup.offsetHeight - 10) + "px";
}

function createHighlight(color: string, note = "") {
  if (selIndex < 0 || !selRange) return;
  let cfi: string;
  try {
    cfi = view.getCFI(selIndex, selRange);
  } catch {
    return;
  }
  annotations.push({ id: uid(), cfi, color, text: selText, note, createdAt: Date.now() });
  try {
    view.addAnnotation({ value: cfi, color });
  } catch {
    /* ignore */
  }
  saveMarks();
  buildHighlights();
  view.deselect?.();
  hideSelPopup();
}

// ---- bookmarks ----
function currentLabel(): string {
  const loc = view?.lastLocation;
  return (
    loc?.tocItem?.label?.trim() ||
    (loc?.fraction != null ? Math.round(loc.fraction * 100) + "%" : "Bookmark")
  );
}

function addBookmark() {
  const cfi = view?.lastLocation?.cfi;
  if (!cfi || bookmarks.some((b) => b.cfi === cfi)) return;
  bookmarks.push({ id: uid(), cfi, label: currentLabel(), createdAt: Date.now() });
  saveMarks();
  buildBookmarks();
  const b = $("#btn-bookmark");
  b.classList.add("on");
  window.setTimeout(() => b.classList.remove("on"), 600);
}

function deleteBookmark(id: string) {
  bookmarks = bookmarks.filter((b) => b.id !== id);
  saveMarks();
  buildBookmarks();
}

function deleteHighlight(a: Annotation) {
  annotations = annotations.filter((x) => x.id !== a.id);
  try {
    view.deleteAnnotation({ value: a.cfi });
  } catch {
    /* ignore */
  }
  saveMarks();
  buildHighlights();
}

// ---- lists ----
function markRow(
  label: string,
  sub: string,
  onOpen: () => void,
  onDelete: () => void,
  swatch?: string,
): HTMLElement {
  const row = document.createElement("div");
  row.className = "mark-row";
  row.innerHTML = `
    ${swatch ? `<span class="mark-swatch" style="background:${swatch}"></span>` : ""}
    <button class="mark-open">
      <span class="mark-label">${escapeHtml(label)}</span>
      ${sub ? `<span class="mark-sub">${escapeHtml(sub)}</span>` : ""}
    </button>
    <button class="mark-del" title="Delete">
      <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>
    </button>`;
  row.querySelector(".mark-open")!.addEventListener("click", onOpen);
  row.querySelector(".mark-del")!.addEventListener("click", (e) => {
    e.stopPropagation();
    onDelete();
  });
  return row;
}

function buildBookmarks() {
  const list = $("#bookmark-list");
  list.innerHTML = "";
  if (!bookmarks.length) {
    list.innerHTML = `<p class="hint">No bookmarks.</p>`;
    return;
  }
  for (const b of [...bookmarks].reverse()) {
    list.appendChild(
      markRow(
        b.label,
        new Date(b.createdAt).toLocaleDateString(),
        () => {
          view?.goTo(b.cfi).catch(() => {});
          closeOverlays();
        },
        () => deleteBookmark(b.id),
      ),
    );
  }
}

function buildHighlights() {
  const list = $("#highlight-list");
  list.innerHTML = "";
  if (!annotations.length) {
    list.innerHTML = `<p class="hint">No highlights.</p>`;
    return;
  }
  for (const a of [...annotations].reverse()) {
    const text = a.text.length > 80 ? a.text.slice(0, 80) + "…" : a.text;
    list.appendChild(
      markRow(
        text,
        a.note || "",
        () => {
          view?.goTo(a.cfi).catch(() => {});
          closeOverlays();
        },
        () => deleteHighlight(a),
        a.color,
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// Text to speech (Web Speech API + foliate word marks)
// ---------------------------------------------------------------------------

// Web Speech works on desktop/iOS; Android WebView lacks it, so we fall back to
// a native Android TextToSpeech engine exposed via the ReaderNative bridge.
const webTTS =
  typeof window !== "undefined" &&
  "speechSynthesis" in window &&
  typeof SpeechSynthesisUtterance !== "undefined";
const nativeTTS = (): boolean =>
  typeof (window as any).ReaderNative?.ttsSpeak === "function";
let ttsEngine: "web" | "native" | "none" = "none";
let ttsSupported = false;

let ttsActive = false; // a read-aloud session is ongoing (playing or paused)
let ttsPlaying = false;
let voices: SpeechSynthesisVoice[] = [];
let ttsVoiceObj: SpeechSynthesisVoice | null = null;
let currentMarks: { name: string; pos: number }[] = [];
let awaitingEnd = false; // guards against stale end events when skipping/seeking

function cancelSpeech() {
  awaitingEnd = false;
  if (ttsEngine === "native") {
    try {
      (window as any).ReaderNative?.ttsStop?.();
    } catch {
      /* ignore */
    }
  } else if (webTTS) {
    speechSynthesis.cancel();
  }
}

function loadVoices() {
  if (!webTTS) return;
  voices = speechSynthesis.getVoices();
  const sel = $<HTMLSelectElement>("#tts-voice");
  sel.innerHTML =
    `<option value="">Default</option>` +
    voices
      .map(
        (v) =>
          `<option value="${v.voiceURI}">${escapeHtml(v.name)} (${v.lang})</option>`,
      )
      .join("");
  sel.value = settings.ttsVoice;
  ttsVoiceObj = voices.find((v) => v.voiceURI === settings.ttsVoice) || null;
}

const ICON_PLAY = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>`;
const ICON_PAUSE = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>`;

function setTtsButton() {
  const b = $("#btn-tts");
  b.innerHTML = ttsPlaying ? ICON_PAUSE : ICON_PLAY;
  b.classList.toggle("on", ttsActive);
  updatePlayPauseIcon();
}

// Highlight + auto-scroll the spoken word (foliate hands us a DOM Range).
// TTS highlights are rendered by wrapping the spoken range in styled <span>s
// (rather than the CSS Custom Highlight API) so font-weight/font-style and the
// rest of the per-layer styling actually render. Two layers can be shown at
// once: the sentence is wrapped first, the word nests on top of it.
let ttsHlSpans: HTMLElement[] = [];
let lastSpokenRange: Range | null = null;

function hexToRgba(hex: string, opacity: number): string {
  const h = (hex || "").replace("#", "");
  const n = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  const r = parseInt(n.slice(0, 2), 16) || 0;
  const g = parseInt(n.slice(2, 4), 16) || 0;
  const b = parseInt(n.slice(4, 6), 16) || 0;
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(100, opacity)) / 100})`;
}

// Build the inline CSS (with !important so it wins over the book's own styles).
function hlStyleCss(s: HighlightStyle): string {
  const p: string[] = ["border-radius:2px"];
  if (s.bg) p.push(`background-color:${hexToRgba(s.bg, s.bgOpacity)} !important`);
  if (s.fg) p.push(`color:${hexToRgba(s.fg, s.fgOpacity)} !important`);
  p.push(`font-weight:${s.fontWeight} !important`);
  p.push(`font-style:${s.fontStyle} !important`);
  const lines: string[] = [];
  if (s.underline !== "none") lines.push("underline");
  if (s.strike) lines.push("line-through");
  if (lines.length) {
    p.push(`text-decoration-line:${lines.join(" ")} !important`);
    p.push(`text-decoration-style:${s.underline !== "none" ? s.underline : "solid"} !important`);
    p.push(`text-decoration-thickness:${s.thickness}px !important`);
    if (s.fg) p.push(`text-decoration-color:${hexToRgba(s.fg, s.fgOpacity)} !important`);
  } else {
    p.push("text-decoration:none !important");
  }
  return p.join(";");
}

function getDocLang(el: Element): string {
  return (
    el.closest("[lang]")?.getAttribute("lang") ||
    el.ownerDocument?.documentElement?.lang ||
    "en"
  );
}

// Wrap every text-node slice inside `range` in a styled span; return the spans.
function wrapRange(range: Range, css: string, doc: Document): HTMLElement[] {
  const spans: HTMLElement[] = [];
  const root =
    range.commonAncestorContainer.nodeType === 3
      ? range.commonAncestorContainer.parentNode!
      : range.commonAncestorContainer;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n as Text;
    if ((t.nodeValue || "").length && range.intersectsNode(t)) nodes.push(t);
  }
  for (const node of nodes) {
    let start = 0;
    let end = node.nodeValue!.length;
    if (node === range.startContainer) start = range.startOffset;
    if (node === range.endContainer) end = range.endOffset;
    if (start >= end) continue;
    let target = node;
    if (end < target.nodeValue!.length) target.splitText(end);
    if (start > 0) target = target.splitText(start);
    const span = doc.createElement("span");
    span.className = "reader-tts-hl";
    span.setAttribute("style", css);
    target.parentNode!.insertBefore(span, target);
    span.appendChild(target);
    spans.push(span);
  }
  return spans;
}

// Find the DOM range of the sentence that contains the spoken word.
function computeSentenceRange(wordRange: Range): Range | null {
  try {
    const doc = wordRange.startContainer.ownerDocument!;
    const startEl =
      wordRange.startContainer.nodeType === 3
        ? wordRange.startContainer.parentElement
        : (wordRange.startContainer as Element);
    const block =
      (startEl?.closest?.(
        "p,li,blockquote,h1,h2,h3,h4,h5,h6,figcaption,dd,dt,td,th,div,section,article",
      ) as Element) || startEl;
    if (!block) return null;

    const walker = doc.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    const segs: { node: Text; start: number }[] = [];
    let text = "";
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const t = n as Text;
      segs.push({ node: t, start: text.length });
      text += t.nodeValue || "";
    }
    if (!text) return null;

    let wordStart = -1;
    for (const s of segs)
      if (s.node === wordRange.startContainer) {
        wordStart = s.start + wordRange.startOffset;
        break;
      }
    if (wordStart < 0) {
      const first = segs.find((s) => wordRange.intersectsNode(s.node));
      if (!first) return null;
      wordStart = first.start;
    }

    let gs = 0;
    let ge = text.length;
    const Seg: any = (Intl as any).Segmenter;
    if (Seg) {
      const seg = new Seg(getDocLang(block), { granularity: "sentence" });
      for (const part of seg.segment(text)) {
        const s = part.index;
        const e = part.index + part.segment.length;
        if (wordStart >= s && wordStart < e) {
          gs = s;
          ge = e;
          break;
        }
      }
    } else {
      const re = /[^.!?]*[.!?]+\s*|[^.!?]+$/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text))) {
        const s = m.index;
        const e = m.index + m[0].length;
        if (wordStart >= s && wordStart < e) {
          gs = s;
          ge = e;
          break;
        }
      }
    }
    while (ge > gs && /\s/.test(text[ge - 1])) ge--;

    const locate = (g: number): [Text, number] => {
      for (const s of segs)
        if (g <= s.start + s.node.nodeValue!.length) return [s.node, g - s.start];
      const last = segs[segs.length - 1];
      return [last.node, last.node.nodeValue!.length];
    };
    const [sn, so] = locate(gs);
    const [en, eo] = locate(ge);
    const r = doc.createRange();
    r.setStart(sn, Math.max(0, Math.min(so, sn.nodeValue!.length)));
    r.setEnd(en, Math.max(0, Math.min(eo, en.nodeValue!.length)));
    return r;
  } catch {
    return null;
  }
}

function ttsHighlight(range: Range) {
  try {
    clearTtsHighlight();
    lastSpokenRange = range.cloneRange();
    const doc = (range.startContainer as Node)?.ownerDocument;
    if (!doc) return;
    // sentence first so the word layer nests on top of it
    if (settings.ttsSentenceHl) {
      const sr = computeSentenceRange(range);
      if (sr) ttsHlSpans.push(...wrapRange(sr, hlStyleCss(settings.ttsSentenceStyle), doc));
    }
    if (settings.ttsWordHl) {
      ttsHlSpans.push(...wrapRange(range.cloneRange(), hlStyleCss(settings.ttsWordStyle), doc));
    }
    view?.renderer?.scrollToAnchor?.(range, false);
  } catch {
    /* ignore */
  }
}

function clearTtsHighlight() {
  try {
    for (const span of ttsHlSpans.reverse()) {
      const parent = span.parentNode;
      if (!parent) continue;
      while (span.firstChild) parent.insertBefore(span.firstChild, span);
      parent.removeChild(span);
      parent.normalize();
    }
  } catch {
    /* ignore */
  }
  ttsHlSpans = [];
}

// Re-render the active highlight after a style/toggle change (live during playback).
function refreshTtsHighlight() {
  if (lastSpokenRange && ttsActive) {
    try {
      ttsHighlight(lastSpokenRange);
    } catch {
      /* ignore */
    }
  } else {
    clearTtsHighlight();
  }
}

// ---- TTS highlight style editor (shared by the word and sentence layers) ----
const HL_PALETTE = [
  "#ffe08a", "#ffeb3b", "#ffd1dc", "#ff8fab", "#cfe8ff", "#a5d8ff",
  "#c8f7c5", "#69db7c", "#e3d7ff", "#ffd8a8", "#ffffff", "#222222",
];
const DEFAULT_WORD_STYLE: HighlightStyle = {
  bg: "#ffe08a", bgOpacity: 100, fg: "", fgOpacity: 100,
  underline: "none", strike: false, thickness: 2, fontStyle: "normal", fontWeight: 700,
};
const DEFAULT_SENTENCE_STYLE: HighlightStyle = {
  bg: "#cfe8ff", bgOpacity: 55, fg: "", fgOpacity: 100,
  underline: "none", strike: false, thickness: 2, fontStyle: "normal", fontWeight: 400,
};

let hlEditTarget: "word" | "sentence" = "word";
function hlEditStyle(): HighlightStyle {
  return hlEditTarget === "word" ? settings.ttsWordStyle : settings.ttsSentenceStyle;
}

function renderSwatches(container: HTMLElement, selected: string) {
  container.innerHTML = ["", ...HL_PALETTE]
    .map((c) => {
      const sel = c === selected ? " sel" : "";
      return c === ""
        ? `<button class="hl-sw hl-sw-none${sel}" data-color="" title="Default">✕</button>`
        : `<button class="hl-sw${sel}" data-color="${c}" title="${c}" style="background:${c}"></button>`;
    })
    .join("");
}

// Curated sample passages (original prose, one per genre) used when no book is
// open — or when the user switches the preview source to "Samples".
// Curated public-domain passages, 2–3 per genre, each with title + author.
const HL_SAMPLES: { genre: string; title: string; author: string; text: string }[] = [
  // --- Literary fiction ---
  {
    genre: "Literary fiction",
    title: "Pride and Prejudice",
    author: "Jane Austen",
    text: "It is a truth universally acknowledged, that a single man in possession of a good fortune, must be in want of a wife. However little known the feelings or views of such a man may be on his first entering a neighbourhood, this truth is so well fixed in the minds of the surrounding families, that he is considered the rightful property of some one or other of their daughters.",
  },
  {
    genre: "Literary fiction",
    title: "Moby-Dick",
    author: "Herman Melville",
    text: "Call me Ishmael. Some years ago—never mind how long precisely—having little or no money in my purse, and nothing particular to interest me on shore, I thought I would sail about a little and see the watery part of the world. It is a way I have of driving off the spleen, and regulating the circulation.",
  },
  {
    genre: "Literary fiction",
    title: "A Tale of Two Cities",
    author: "Charles Dickens",
    text: "It was the best of times, it was the worst of times, it was the age of wisdom, it was the age of foolishness, it was the epoch of belief, it was the epoch of incredulity, it was the season of Light, it was the season of Darkness, it was the spring of hope, it was the winter of despair.",
  },

  // --- Management & leadership ---
  {
    genre: "Management",
    title: "The Art of War",
    author: "Sun Tzu",
    text: "The art of war teaches us to rely not on the likelihood of the enemy's not coming, but on our own readiness to receive him; not on the chance of his not attacking, but rather on the fact that we have made our own position unassailable. Hence the saying: know the enemy and know yourself, and in a hundred battles you will never be in peril.",
  },
  {
    genre: "Management",
    title: "The Wealth of Nations",
    author: "Adam Smith",
    text: "It is not from the benevolence of the butcher, the brewer, or the baker that we expect our dinner, but from their regard to their own interest. We address ourselves, not to their humanity but to their self-love, and never talk to them of our own necessities but of their advantages.",
  },
  {
    genre: "Management",
    title: "The Prince",
    author: "Niccolò Machiavelli",
    text: "It ought to be remembered that there is nothing more difficult to take in hand, more perilous to conduct, or more uncertain in its success, than to take the lead in the introduction of a new order of things. For the reformer has enemies in all who profit by the old order, and only lukewarm defenders in all those who would profit by the new.",
  },

  // --- Psychology & the mind ---
  {
    genre: "Psychology",
    title: "Meditations",
    author: "Marcus Aurelius",
    text: "You have power over your mind—not outside events. Realize this, and you will find strength. The happiness of your life depends upon the quality of your thoughts; therefore guard accordingly, and take care that you entertain no notions unsuitable to virtue and reasonable nature.",
  },
  {
    genre: "Psychology",
    title: "The Principles of Psychology",
    author: "William James",
    text: "The greatest weapon against stress is our ability to choose one thought over another. The art of being wise is the art of knowing what to overlook. My experience is what I agree to attend to; only those items which I notice shape my mind—without selective interest, experience is an utter chaos.",
  },
  {
    genre: "Psychology",
    title: "Walden",
    author: "Henry David Thoreau",
    text: "I went to the woods because I wished to live deliberately, to front only the essential facts of life, and see if I could not learn what it had to teach, and not, when I came to die, discover that I had not lived. I did not wish to live what was not life, living is so dear.",
  },

  // --- Children's ---
  {
    genre: "Children's",
    title: "Alice's Adventures in Wonderland",
    author: "Lewis Carroll",
    text: "Alice was beginning to get very tired of sitting by her sister on the bank, and of having nothing to do: once or twice she had peeped into the book her sister was reading, but it had no pictures or conversations in it, “and what is the use of a book,” thought Alice, “without pictures or conversations?”",
  },
  {
    genre: "Children's",
    title: "The Velveteen Rabbit",
    author: "Margery Williams",
    text: "“Real isn't how you are made,” said the Skin Horse. “It's a thing that happens to you. When a child loves you for a long, long time, not just to play with, but really loves you, then you become Real. It doesn't happen all at once. You become. It takes a long time.”",
  },
  {
    genre: "Children's",
    title: "The Wonderful Wizard of Oz",
    author: "L. Frank Baum",
    text: "Dorothy lived in the midst of the great Kansas prairies, with Uncle Henry, who was a farmer, and Aunt Em, who was the farmer's wife. Their house was small, for the lumber to build it had to be carried by wagon many miles, and there were four walls, a floor and a roof, which made one room.",
  },

  // --- Young adult ---
  {
    genre: "Young adult",
    title: "Anne of Green Gables",
    author: "L. M. Montgomery",
    text: "It's been my experience that you can nearly always enjoy things if you make up your mind firmly that you will. And of course you must look on the bright side. Tomorrow is always fresh, with no mistakes in it yet. Isn't it splendid to think of all the things there are to find out about?",
  },
  {
    genre: "Young adult",
    title: "Little Women",
    author: "Louisa May Alcott",
    text: "“Christmas won't be Christmas without any presents,” grumbled Jo, lying on the rug. “It's so dreadful to be poor!” sighed Meg, looking down at her old dress. “I don't think it's fair for some girls to have plenty of pretty things, and other girls nothing at all,” added little Amy, with an injured sniff.",
  },
  {
    genre: "Young adult",
    title: "The Adventures of Huckleberry Finn",
    author: "Mark Twain",
    text: "You don't know about me, without you have read a book by the name of The Adventures of Tom Sawyer, but that ain't no matter. That book was made by Mr. Mark Twain, and he told the truth, mainly. There was things which he stretched, but mainly he told the truth.",
  },

  // --- Romance ---
  {
    genre: "Romance",
    title: "Jane Eyre",
    author: "Charlotte Brontë",
    text: "I have for the first time found what I can truly love—I have found you. You are my sympathy—my better self—my good angel. I am bound to you with a strong attachment. I think you good, gifted, lovely: a fervent, a solemn passion is conceived in my heart; it leans to you, draws you to my centre and spring of life.",
  },
  {
    genre: "Romance",
    title: "Persuasion",
    author: "Jane Austen",
    text: "You pierce my soul. I am half agony, half hope. Tell me not that I am too late, that such precious feelings are gone for ever. I offer myself to you again with a heart even more your own than when you almost broke it eight years and a half ago. Dare not say that man forgets sooner than woman.",
  },
  {
    genre: "Romance",
    title: "Wuthering Heights",
    author: "Emily Brontë",
    text: "Whatever our souls are made of, his and mine are the same. If all else perished, and he remained, I should still continue to be; and if all else remained, and he were annihilated, the universe would turn to a mighty stranger. He's always, always in my mind: not as a pleasure, but as my own being.",
  },
];

let hlPreviewText = "";
let hlPreviewCaption = "";
let hlSampleIdx = 0;
let hlPreviewSrc: "book" | "sample" = "book";

function isGoodPara(t: string): boolean {
  if (t.length < 160 || t.length > 620) return false;
  if (t.split(" ").length < 28) return false;
  if ((t.match(/[.!?]/g) || []).length < 2) return false;
  if (t === t.toUpperCase()) return false; // skip ALL-CAPS headings
  return true;
}

// Pull a random, readable paragraph from the open book (or null if none fit).
async function pickBookParagraph(): Promise<string | null> {
  try {
    const sections: any[] = view?.book?.sections || [];
    if (!sections.length) return null;
    const idxs = sections.map((_, i) => i);
    for (let i = idxs.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [idxs[i], idxs[j]] = [idxs[j], idxs[i]];
    }
    let tried = 0;
    for (const i of idxs) {
      if (tried++ > 8) break;
      let doc: Document | undefined;
      try {
        doc = await sections[i].createDocument?.();
      } catch {
        continue;
      }
      if (!doc) continue;
      const good = [...doc.querySelectorAll("p")]
        .map((p) => (p.textContent || "").replace(/\s+/g, " ").trim())
        .filter(isGoodPara);
      if (good.length) return good[Math.floor(Math.random() * good.length)];
    }
    return null;
  } catch {
    return null;
  }
}

// Locate the middle sentence of a paragraph and a middle word within it.
function centerSentenceWord(text: string) {
  const sents: { s: number; e: number }[] = [];
  const Seg: any = (Intl as any).Segmenter;
  if (Seg) {
    for (const part of new Seg("en", { granularity: "sentence" }).segment(text)) {
      const s = part.index;
      const e = part.index + part.segment.length;
      if (text.slice(s, e).trim()) sents.push({ s, e });
    }
  } else {
    const re = /[^.!?]*[.!?]+\s*|[^.!?]+$/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) if (m[0].trim()) sents.push({ s: m.index, e: m.index + m[0].length });
  }
  if (!sents.length) sents.push({ s: 0, e: text.length });
  const sc = sents[Math.floor(sents.length / 2)];
  let ss = sc.s;
  let se = sc.e;
  while (se > ss && /\s/.test(text[se - 1])) se--;
  while (ss < se && /\s/.test(text[ss])) ss++;

  const sentText = text.slice(ss, se);
  const words: { s: number; e: number }[] = [];
  if (Seg) {
    for (const part of new Seg("en", { granularity: "word" }).segment(sentText))
      if ((part as any).isWordLike)
        words.push({ s: ss + part.index, e: ss + part.index + part.segment.length });
  } else {
    const re = /\S+/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(sentText))) words.push({ s: ss + m.index, e: ss + m.index + m[0].length });
  }
  let ws = ss;
  let we = se;
  if (words.length) {
    const wc = words[Math.floor(words.length / 2)];
    ws = wc.s;
    we = wc.e;
  }
  return { ss, se, ws, we };
}

function renderHlPreviewParagraph() {
  const t = hlPreviewText;
  const { ss, se, ws, we } = centerSentenceWord(t);
  const html =
    escapeHtml(t.slice(0, ss)) +
    `<span id="hl-prev-sent">` +
    escapeHtml(t.slice(ss, ws)) +
    `<span id="hl-prev-word">` +
    escapeHtml(t.slice(ws, we)) +
    `</span>` +
    escapeHtml(t.slice(we, se)) +
    `</span>` +
    escapeHtml(t.slice(se));
  $("#hl-preview").innerHTML =
    `<div class="hl-prev-cap">${escapeHtml(hlPreviewCaption)}</div>` +
    `<p class="hl-prev-text">${html}</p>`;
}

// Title — Author of the currently open book (best-effort from its metadata).
function openBookLabel(): string {
  try {
    const m = view?.book?.metadata;
    const title = (m && formatLangMap(m.title)) || "";
    const author = (m && formatContributor(m.author)) || "";
    if (title && author) return `“${title}”, ${author}`;
    if (title) return `“${title}”`;
  } catch {
    /* ignore */
  }
  return "";
}

// Choose a passage according to the selected source ("book" or "sample").
async function pickPreviewPassage(advance = false) {
  // advancing samples jumps to a different random passage for variety
  if (advance && hlPreviewSrc === "sample" && HL_SAMPLES.length > 1) {
    let n = hlSampleIdx;
    while (n === hlSampleIdx) n = Math.floor(Math.random() * HL_SAMPLES.length);
    hlSampleIdx = n;
  }
  let text = "";
  let caption = "";
  if (hlPreviewSrc === "book" && view?.book) {
    const bp = await pickBookParagraph();
    if (bp) {
      text = bp;
      const label = openBookLabel();
      caption = label ? "From your book · " + label : "From your book";
    }
  }
  if (!text) {
    const c = HL_SAMPLES[((hlSampleIdx % HL_SAMPLES.length) + HL_SAMPLES.length) % HL_SAMPLES.length];
    text = c.text;
    caption = `${c.genre} · “${c.title}”, ${c.author}`;
  }
  hlPreviewText = text;
  hlPreviewCaption = caption;
  renderHlPreviewParagraph();
  updateHlPreview();
}

function syncPreviewSrcButtons() {
  const hasBook = !!view?.book;
  document.querySelectorAll<HTMLElement>("#hl-prev-src .hl-src-btn").forEach((b) => {
    const src = b.dataset.src as "book" | "sample";
    b.classList.toggle("active", src === hlPreviewSrc);
    b.toggleAttribute("disabled", src === "book" && !hasBook);
  });
}

function updateHlPreview() {
  const sent = document.getElementById("hl-prev-sent");
  const word = document.getElementById("hl-prev-word");
  if (sent) sent.setAttribute("style", hlStyleCss(settings.ttsSentenceStyle));
  if (word) word.setAttribute("style", hlStyleCss(settings.ttsWordStyle));
}

function syncHlEditor() {
  const s = hlEditStyle();
  renderSwatches($("#hl-bg-swatches"), s.bg);
  renderSwatches($("#hl-fg-swatches"), s.fg);
  $<HTMLInputElement>("#hl-bg-op").value = String(s.bgOpacity);
  $("#hl-bg-op-val").textContent = s.bgOpacity + "%";
  $<HTMLInputElement>("#hl-fg-op").value = String(s.fgOpacity);
  $("#hl-fg-op-val").textContent = s.fgOpacity + "%";
  $<HTMLSelectElement>("#hl-underline").value = s.underline;
  $<HTMLInputElement>("#hl-thickness").value = String(s.thickness);
  $("#hl-thickness-val").textContent = s.thickness + "px";
  $<HTMLSelectElement>("#hl-fontstyle").value = s.fontStyle;
  $<HTMLSelectElement>("#hl-fontweight").value = String(s.fontWeight);
  $<HTMLInputElement>("#hl-strike").checked = s.strike;
  initRangeFills($("#hl-style-sheet"));
  updateHlPreview();
}

function openHlEditor(which: "word" | "sentence") {
  hlEditTarget = which;
  $("#hl-sheet-title").textContent =
    which === "word" ? "Current word: highlight style" : "Current sentence: highlight style";
  // default the preview source to the open book, else samples
  if (!view?.book) hlPreviewSrc = "sample";
  syncHlEditor();
  syncPreviewSrcButtons();
  // seed an immediate passage so the preview is never blank, then refresh
  if (!hlPreviewText) {
    const c = HL_SAMPLES[hlSampleIdx % HL_SAMPLES.length];
    hlPreviewText = c.text;
    hlPreviewCaption = `${c.genre} · “${c.title}”, ${c.author}`;
    renderHlPreviewParagraph();
    updateHlPreview();
  }
  $("#hl-style-sheet").hidden = false;
  pickPreviewPassage();
}

function commitHl() {
  saveSettings(settings);
  updateHlPreview();
  refreshTtsHighlight();
}

function wireHlEditor() {
  const wireSwatch = (sel: string, key: "bg" | "fg") =>
    $(sel).addEventListener("click", (e) => {
      const b = (e.target as HTMLElement).closest?.(".hl-sw") as HTMLElement | null;
      if (!b) return;
      (hlEditStyle() as any)[key] = b.dataset.color || "";
      renderSwatches($(sel), b.dataset.color || "");
      commitHl();
    });
  wireSwatch("#hl-bg-swatches", "bg");
  wireSwatch("#hl-fg-swatches", "fg");

  $("#hl-prev-src").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest?.(".hl-src-btn") as HTMLElement | null;
    if (!b || b.hasAttribute("disabled")) return;
    hlPreviewSrc = (b.dataset.src as "book" | "sample") || "sample";
    syncPreviewSrcButtons();
    pickPreviewPassage();
  });
  $("#hl-shuffle").addEventListener("click", () => pickPreviewPassage(true));

  $<HTMLInputElement>("#hl-bg-op").addEventListener("input", (e) => {
    hlEditStyle().bgOpacity = +(e.target as HTMLInputElement).value;
    $("#hl-bg-op-val").textContent = hlEditStyle().bgOpacity + "%";
    commitHl();
  });
  $<HTMLInputElement>("#hl-fg-op").addEventListener("input", (e) => {
    hlEditStyle().fgOpacity = +(e.target as HTMLInputElement).value;
    $("#hl-fg-op-val").textContent = hlEditStyle().fgOpacity + "%";
    commitHl();
  });
  $<HTMLSelectElement>("#hl-underline").addEventListener("change", (e) => {
    hlEditStyle().underline = (e.target as HTMLSelectElement).value as HighlightStyle["underline"];
    commitHl();
  });
  $<HTMLInputElement>("#hl-thickness").addEventListener("input", (e) => {
    hlEditStyle().thickness = +(e.target as HTMLInputElement).value;
    $("#hl-thickness-val").textContent = hlEditStyle().thickness + "px";
    commitHl();
  });
  $<HTMLSelectElement>("#hl-fontstyle").addEventListener("change", (e) => {
    hlEditStyle().fontStyle = (e.target as HTMLSelectElement).value as HighlightStyle["fontStyle"];
    commitHl();
  });
  $<HTMLSelectElement>("#hl-fontweight").addEventListener("change", (e) => {
    hlEditStyle().fontWeight = +(e.target as HTMLSelectElement).value;
    commitHl();
  });
  $<HTMLInputElement>("#hl-strike").addEventListener("change", (e) => {
    hlEditStyle().strike = (e.target as HTMLInputElement).checked;
    commitHl();
  });

  $("#hl-reset").addEventListener("click", () => {
    const def = hlEditTarget === "word" ? DEFAULT_WORD_STYLE : DEFAULT_SENTENCE_STYLE;
    if (hlEditTarget === "word") settings.ttsWordStyle = { ...def };
    else settings.ttsSentenceStyle = { ...def };
    syncHlEditor();
    commitHl();
  });
  $("#hl-done").addEventListener("click", () => ($("#hl-style-sheet").hidden = true));
  $("#hl-style-sheet").addEventListener("click", (e) => {
    if (e.target === $("#hl-style-sheet")) $("#hl-style-sheet").hidden = true;
  });
}

// Convert foliate's SSML (text + <mark name>) into plain text + mark positions.
function parseSSML(ssml: string): { text: string; marks: { name: string; pos: number }[] } {
  let text = "";
  const marks: { name: string; pos: number }[] = [];
  try {
    const doc = new DOMParser().parseFromString(ssml, "application/xml");
    const walk = (node: Node) => {
      node.childNodes.forEach((child) => {
        if (child.nodeType === 3) text += child.nodeValue || "";
        else if (child.nodeType === 1) {
          const el = child as Element;
          const ln = el.localName;
          if (ln === "mark")
            marks.push({ name: el.getAttribute("name") || "", pos: text.length });
          else if (ln === "break") text += " ";
          else walk(child);
        }
      });
    };
    if (doc.documentElement) walk(doc.documentElement);
  } catch {
    /* ignore */
  }
  return { text, marks };
}

async function ensureTTS(): Promise<boolean> {
  if (!view) return false;
  if (!view.tts) {
    try {
      await view.initTTS("word", ttsHighlight);
    } catch (e) {
      console.error(e);
      return false;
    }
  }
  return !!view.tts;
}

// Highlight the spoken word given its character index in the current block.
function handleTtsBoundary(charIndex: number) {
  let m: { name: string; pos: number } | null = null;
  for (const mk of currentMarks) {
    if (mk.pos <= charIndex) m = mk;
    else break;
  }
  if (m && view?.tts) {
    try {
      view.tts.setMark(m.name);
    } catch {
      /* ignore */
    }
  }
}

function handleTtsEnd() {
  if (!awaitingEnd) return; // ignore end events from a cancelled utterance
  awaitingEnd = false;
  if (ttsActive && ttsPlaying) onBlockEnd();
}

function speakSSML(ssml: string | undefined) {
  if (!ssml) {
    onBlockEnd();
    return;
  }
  const { text, marks } = parseSSML(ssml);
  if (!text.trim()) {
    onBlockEnd();
    return;
  }
  currentMarks = marks;
  awaitingEnd = true;
  if (ttsEngine === "native") {
    try {
      (window as any).ReaderNative.ttsSpeak(text, settings.ttsRate);
    } catch {
      handleTtsEnd();
    }
    return;
  }
  const u = new SpeechSynthesisUtterance(text);
  u.rate = settings.ttsRate;
  if (ttsVoiceObj) u.voice = ttsVoiceObj;
  u.onboundary = (e) => handleTtsBoundary(e.charIndex);
  u.onend = handleTtsEnd;
  u.onerror = handleTtsEnd;
  speechSynthesis.speak(u);
}

function onBlockEnd() {
  let next: string | undefined;
  try {
    next = view?.tts?.next();
  } catch {
    /* ignore */
  }
  if (next) speakSSML(next);
  else if (settings.autoAdvance) advanceSection();
  else stopTTS();
}

let advancing = false;
async function advanceSection() {
  if (advancing) return;
  advancing = true;
  try {
    await view.next(); // move to the next section/page
    await new Promise((r) => setTimeout(r, 350));
    view.tts = null; // re-init TTS against the newly loaded document
    if (!(await ensureTTS())) return stopTTS();
    const ssml = view.tts.start();
    if (ssml) speakSSML(ssml);
    else stopTTS();
  } catch (e) {
    console.error(e);
    stopTTS();
  } finally {
    advancing = false;
  }
}

async function startTTS() {
  if (!ttsSupported || !view) return;
  stopAudio(); // the two playback modes are mutually exclusive
  if (!(await ensureTTS())) return;
  ttsActive = true;
  ttsPlaying = true;
  showPlayer("tts");
  setTtsButton();
  applyVolumeNative(); // release volume keys so they control speech loudness
  // keep an OS media session alive so headphone buttons reach us during TTS
  ensureSilence();
  ttsSilence.play().catch(() => {});
  setMediaMetadata("Read aloud");
  setMediaState(true);

  // Start from the selection if any, else from the first word of the current
  // view, else from the section start.
  let ssml: string | undefined;
  try {
    const doc = view.renderer.getContents()?.[0]?.doc;
    const sel = doc?.getSelection?.();
    if (sel && !sel.isCollapsed && sel.rangeCount && sel.toString().trim()) {
      ssml = view.tts.from(sel.getRangeAt(0));
    } else if (view.lastLocation?.range) {
      ssml = view.tts.from(view.lastLocation.range);
    } else {
      ssml = view.tts.start();
    }
  } catch (e) {
    console.error(e);
    try {
      ssml = view.tts.start();
    } catch {
      /* ignore */
    }
  }
  view.deselect?.();
  speakSSML(ssml);
}

function pauseResumeTTS() {
  if (!ttsActive) return;
  if (ttsEngine === "native") {
    // Android TextToSpeech has no pause — stop, and resume from the last word.
    if (ttsPlaying) {
      awaitingEnd = false; // the stop below must not trigger auto-advance
      try {
        (window as any).ReaderNative?.ttsStop?.();
      } catch {
        /* ignore */
      }
      ttsPlaying = false;
    } else {
      ttsPlaying = true;
      try {
        speakSSML(view.tts.resume());
      } catch {
        /* ignore */
      }
    }
  } else {
    if (ttsPlaying) {
      speechSynthesis.pause();
      ttsPlaying = false;
    } else {
      speechSynthesis.resume();
      ttsPlaying = true;
    }
  }
  if (ttsPlaying) ttsSilence.play().catch(() => {});
  else ttsSilence.pause();
  setMediaState(ttsPlaying);
  setTtsButton();
}

function stopTTS() {
  awaitingEnd = false;
  if (ttsEngine === "native") {
    try {
      (window as any).ReaderNative?.ttsStop?.();
    } catch {
      /* ignore */
    }
  } else if (webTTS) {
    speechSynthesis.cancel();
  }
  const wasActive = ttsActive;
  ttsActive = false;
  ttsPlaying = false;
  clearTtsHighlight();
  ttsSilence.pause();
  setMediaState(false);
  setTtsButton();
  applyVolumeNative();
  if (wasActive) hidePlayer();
}

// ---------------------------------------------------------------------------
// Unified playback bar (shared by TTS and the audiobook player)
// ---------------------------------------------------------------------------

let playerMode: "tts" | "audio" | null = null;

function fmtTime(s: number): string {
  if (!isFinite(s)) return "0:00";
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${sec.toString().padStart(2, "0")}`;
}

function updatePlayPauseIcon() {
  const playing =
    playerMode === "tts" ? ttsPlaying : playerMode === "audio" ? !audioEl.paused : false;
  $("#pb-play").innerHTML = playing ? ICON_PAUSE : ICON_PLAY;
}

function showPlayer(mode: "tts" | "audio") {
  playerMode = mode;
  const bar = $("#player-bar");
  bar.hidden = false;
  // TTS = simple single bar (stop + speed inline); audiobook = 4 buttons + more sheet
  bar.classList.toggle("mode-tts", mode === "tts");
  bar.classList.toggle("mode-audio", mode === "audio");
  setSpeedLabel(mode === "audio" ? audioRate : settings.ttsRate);
  if (mode === "tts") {
    $("#pb-cur").textContent = "0%";
    $("#pb-dur").textContent = "";
  }
  const isAudioQueue = mode === "audio" && audioNames.length > 1;
  $("#pb-queue-wrap").hidden = !isAudioQueue;
  syncRepeatUi();
  updatePlayPauseIcon();
}

// the speed value shows on both the TTS pill and the audiobook "more" chip
function setSpeedLabel(v: number) {
  const t = (Number.isInteger(v) ? v : +v.toFixed(2)) + "×";
  const a = document.getElementById("pb-speed-label");
  const b = document.getElementById("pm-speed-label");
  if (a) a.textContent = t;
  if (b) b.textContent = t;
}

function hidePlayer() {
  $("#player-bar").hidden = true;
  $("#queue-sheet").hidden = true;
  $("#player-more").hidden = true;
  playerMode = null;
}

// ---------------------------------------------------------------------------
// Audiobook (per-chapter audio files mapped to the book's chapters)
// ---------------------------------------------------------------------------

const audioEl = $<HTMLAudioElement>("#audio-el");
let audioNames: string[] = [];
let audioMap: number[] = []; // track index → chapter index
let audioTrack = 0;
let audioContinuous = false; // per-book: play as a queue, ignore chapter map
let audioCover = ""; // book cover, used as queue "album art"
const trackDurations: (number | undefined)[] = []; // lazily filled for the list

// distribute N tracks across C chapters in order (used when no map is saved)
function defaultAudioMap(nTracks: number, nChapters: number): number[] {
  return Array.from({ length: nTracks }, (_, i) =>
    nChapters > 0 ? Math.min(nChapters - 1, Math.floor((i * nChapters) / nTracks)) : 0,
  );
}

// load the saved map for the open book, defaulting if absent/stale
async function loadAudioMap() {
  if (!currentId) {
    audioMap = [];
    return;
  }
  const saved = await getAudioMap(currentId);
  if (saved.length === audioNames.length) audioMap = saved;
  else audioMap = defaultAudioMap(audioNames.length, tocTop().length);
}
let audioActive = false;
let audioUrl: string | null = null;
let audioSaveTimer: number | undefined;
let audioRate = parseFloat(localStorage.getItem("audioRate") || "1") || 1;
let audioImportTarget: "play" | "details" = "play"; // where an audio import goes

// Flatten a (possibly nested) TOC into a depth-tagged list.
function flattenToc(
  items: any[] | undefined,
  depth = 0,
  out: { label: string; href: string; depth: number }[] = [],
): { label: string; href: string; depth: number }[] {
  for (const it of items || []) {
    out.push({ label: it.label || "", href: it.href || "", depth });
    if (it.subitems?.length) flattenToc(it.subitems, depth + 1, out);
  }
  return out;
}

// All chapters (incl. nested) used for the track↔chapter mapping.
function tocTop(): { label: string; href: string; depth: number }[] {
  return flattenToc(view?.book?.toc);
}

// move the text to the chapter this track is mapped to. Off in continuous mode,
// and off when the user has disabled auto-advance (text shouldn't follow audio).
function syncTextToTrack(i: number) {
  if (audioContinuous || !settings.autoAdvance) return;
  const toc = tocTop();
  const ch = audioMap[i];
  if (ch == null || ch < 0 || !toc[ch]?.href) return;
  // don't jump if the reader is already in that chapter
  if (currentChapterIndex() === ch) return;
  view?.goTo(toc[ch].href).catch(() => {});
}

// Index (in the flattened TOC) of the chapter the reader is currently in.
function currentChapterIndex(): number {
  const toc = tocTop();
  const cur = (view as any)?.lastLocation?.tocItem;
  const href = cur?.href as string | undefined;
  if (href) {
    let i = toc.findIndex((t) => t.href === href);
    if (i < 0) {
      const bare = href.split("#")[0];
      i = toc.findIndex((t) => (t.href || "").split("#")[0] === bare);
    }
    if (i >= 0) return i;
  }
  return 0;
}

// The audio track mapped to a chapter — exact match, else the closest preceding.
function trackForChapter(ch: number): number {
  const exact = audioMap.indexOf(ch);
  if (exact >= 0) return exact;
  let best = 0;
  let bestCh = -1;
  for (let i = 0; i < audioMap.length; i++) {
    if (audioMap[i] <= ch && audioMap[i] > bestCh) {
      bestCh = audioMap[i];
      best = i;
    }
  }
  return best;
}

const AUDIO_RE = /\.(m4b|m4a|mp4|mp3|aac|ogg|oga|opus|wav|flac)$/i;

// Store audio files for a book (ordered by name). Returns the track names.
async function storeAudio(bookId: string, files: File[]): Promise<string[] | null> {
  // a folder import may include covers/metadata — keep only audio
  const audio = files.filter(
    (f) => AUDIO_RE.test(f.name) || f.type.startsWith("audio/"),
  );
  if (!audio.length) {
    alert("No audio files found.");
    return null;
  }
  const key = (f: File) => (f as any).webkitRelativePath || f.name;
  const sorted = audio.sort((a, b) =>
    key(a).localeCompare(key(b), undefined, { numeric: true }),
  );
  const names = sorted.map((f) => f.name);
  await setAudioTracks(bookId, names);
  for (let i = 0; i < sorted.length; i++) await setAudioBlob(bookId, i, sorted[i]);
  saveAudioPos(bookId, { track: 0, time: 0 });
  return names;
}

async function importAudio(files: File[]) {
  if (!currentId) return;
  const names = await storeAudio(currentId, files);
  if (!names) return;
  audioNames = names;
  openAudiobook();
}

// Per-file resume positions (seconds), keyed by track index.
function trackTimes(id: string): number[] {
  try {
    return JSON.parse(localStorage.getItem(`audioTimes:${id}`) || "[]");
  } catch {
    return [];
  }
}
function setTrackTime(id: string, i: number, t: number): void {
  const a = trackTimes(id);
  a[i] = t;
  localStorage.setItem(`audioTimes:${id}`, JSON.stringify(a));
}
let audioResume = localStorage.getItem("audioResume") !== "0";

// time === undefined → resume this file where it was left off (if enabled).
async function playTrack(i: number, time?: number, autoplay = true) {
  if (!currentId) return;
  if (i < 0 || i >= audioNames.length) {
    stopAudio();
    return;
  }
  // remember where we were in the file we're leaving
  if (audioActive && audioTrack !== i && audioEl.currentTime > 0)
    setTrackTime(currentId, audioTrack, audioEl.currentTime);
  const startAt = time != null ? time : audioResume ? trackTimes(currentId)[i] || 0 : 0;
  audioTrack = i;
  updateQueueCurrent(i);
  const blob = await getAudioBlob(currentId, i);
  if (!blob) return;
  if (audioUrl) URL.revokeObjectURL(audioUrl);
  audioUrl = URL.createObjectURL(blob);
  audioEl.src = audioUrl;
  audioEl.playbackRate = audioRate;
  syncTextToTrack(i);
  const toc = tocTop();
  const label =
    toc.length === audioNames.length && toc[i]?.label
      ? toc[i].label.trim()
      : audioNames[i] || "Audiobook";
  setMediaMetadata(audioNames.length > 1 ? `${i + 1}. ${label}` : label);
  const begin = () => {
    try {
      if (startAt) audioEl.currentTime = startAt;
    } catch {
      /* ignore */
    }
    if (autoplay) audioEl.play().catch(() => {});
  };
  if (audioEl.readyState >= 1) begin();
  else audioEl.addEventListener("loadedmetadata", begin, { once: true });
}

async function openAudiobook() {
  if (!currentId || !view) return;
  if (!audioNames.length) {
    audioImportTarget = "play";
    pickAudio();
    return;
  }
  stopTTS();
  audioContinuous = loadAudioContinuous(currentId);
  await loadAudioCover();
  audioActive = true;
  showPlayer("audio");

  // which file to start on; the per-file resume position is applied by playTrack
  const track = audioContinuous
    ? Math.min(loadAudioPos(currentId).track, audioNames.length - 1) // standalone queue
    : trackForChapter(currentChapterIndex()); // chapter the reader is in
  renderQueue();
  await playTrack(track);
}

// Cache the open book's cover (used as the queue's "album art").
async function loadAudioCover() {
  audioCover = "";
  if (!currentId) return;
  try {
    const rec = await getBook(currentId);
    audioCover = rec?.cover || "";
  } catch {
    /* ignore */
  }
}

function stopAudio() {
  audioEl.pause();
  if (audioActive) {
    audioActive = false;
    hidePlayer();
  }
}

function persistAudioPos() {
  if (currentId && audioActive) {
    saveAudioPos(currentId, { track: audioTrack, time: audioEl.currentTime });
    setTrackTime(currentId, audioTrack, audioEl.currentTime); // per-file resume
    markDirty();
  }
}

// ---- Audio queue (horizontal strip + expandable list) --------------------

// Display name for a track: chapter title when 1:1, else the file name.
function trackLabel(i: number): string {
  const toc = tocTop();
  if (toc.length === audioNames.length && toc[i]?.label) return toc[i].label.trim();
  return audioNames[i] || `Track ${i + 1}`;
}

function queueArt(cls: string): string {
  return audioCover
    ? `<img class="${cls}" src="${audioCover}" alt="" />`
    : `<div class="${cls} q-art-ph">${icon("headphones")}</div>`;
}

function renderQueue() {
  const wrap = $("#pb-queue");
  if (audioNames.length <= 1) {
    wrap.innerHTML = "";
    return;
  }
  wrap.innerHTML = audioNames
    .map(
      (_, i) => `
      <button class="q-card${i === audioTrack ? " current" : ""}" data-i="${i}" title="${escapeHtml(audioNames[i])}">
        ${queueArt("q-art")}
        <div class="q-name"><span>${escapeHtml(trackLabel(i))}</span></div>
      </button>`,
    )
    .join("");
  requestAnimationFrame(() => {
    centerQueueCard(audioTrack, false);
    applyMarquee();
  });
}

function centerQueueCard(i: number, smooth: boolean) {
  const wrap = $("#pb-queue");
  const card = wrap.querySelector<HTMLElement>(`.q-card[data-i="${i}"]`);
  if (!card) return;
  const left = card.offsetLeft - (wrap.clientWidth - card.clientWidth) / 2;
  wrap.scrollTo({ left: Math.max(0, left), behavior: smooth ? "smooth" : "auto" });
}

// Marquee the current card's name only when it overflows.
function applyMarquee() {
  const name = $("#pb-queue").querySelector<HTMLElement>(".q-card.current .q-name");
  if (!name) return;
  const span = name.firstElementChild as HTMLElement | null;
  name.classList.remove("marquee");
  if (span && span.scrollWidth > name.clientWidth + 2) {
    name.style.setProperty("--shift", `${name.clientWidth - span.scrollWidth - 6}px`);
    name.classList.add("marquee");
  }
}

function updateQueueCurrent(i: number) {
  $("#pb-queue")
    .querySelectorAll<HTMLElement>(".q-card")
    .forEach((c) => c.classList.toggle("current", Number(c.dataset.i) === i));
  centerQueueCard(i, true);
  requestAnimationFrame(applyMarquee);
  $("#queue-list")
    .querySelectorAll<HTMLElement>(".q-row")
    .forEach((r) => r.classList.toggle("current", Number(r.dataset.i) === i));
}

function openQueueSheet() {
  $<HTMLInputElement>("#q-continuous").checked = audioContinuous;
  renderQueueList();
  $("#queue-sheet").hidden = false;
  loadTrackDurations();
}

function renderQueueList() {
  $("#queue-list").innerHTML = audioNames
    .map((name, i) => {
      const main = trackLabel(i);
      const sub = name !== main ? `<div class="q-row-sub">${escapeHtml(name)}</div>` : "";
      const dur = trackDurations[i] != null ? fmtTime(trackDurations[i]!) : "…";
      return `
      <button class="q-row${i === audioTrack ? " current" : ""}" data-i="${i}">
        ${queueArt("q-row-art")}
        <div class="q-row-main">
          <div class="q-row-name">${escapeHtml(main)}</div>
          ${sub}
        </div>
        <div class="q-row-dur" data-dur="${i}">${dur}</div>
      </button>`;
    })
    .join("");
}

function readDuration(blob: Blob): Promise<number | undefined> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const a = new Audio();
    a.preload = "metadata";
    a.onloadedmetadata = () => {
      const d = a.duration;
      URL.revokeObjectURL(url);
      resolve(isFinite(d) && d > 0 ? d : undefined);
    };
    a.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(undefined);
    };
    a.src = url;
  });
}

let durLoading = false;
// Fill track durations lazily (sequential, so 40+ files don't all decode at once).
async function loadTrackDurations() {
  if (durLoading || !currentId) return;
  durLoading = true;
  const id = currentId;
  try {
    for (let i = 0; i < audioNames.length; i++) {
      if ($("#queue-sheet").hidden || id !== currentId) break;
      if (trackDurations[i] != null) continue;
      const blob = await getAudioBlob(id, i);
      if (!blob) continue;
      trackDurations[i] = await readDuration(blob);
      const cell = document.querySelector(`#queue-list .q-row-dur[data-dur="${i}"]`);
      if (cell) cell.textContent = trackDurations[i] != null ? fmtTime(trackDurations[i]!) : "–";
    }
  } finally {
    durLoading = false;
  }
}

function wireQueueSheet() {
  $("#queue-close").addEventListener("click", () => ($("#queue-sheet").hidden = true));
  $("#queue-sheet").addEventListener("click", (e) => {
    if (e.target === $("#queue-sheet")) $("#queue-sheet").hidden = true;
  });
  $<HTMLInputElement>("#q-continuous").addEventListener("change", (e) => {
    audioContinuous = (e.target as HTMLInputElement).checked;
    if (currentId) saveAudioContinuous(currentId, audioContinuous);
    markDirty();
  });
  $("#pb-queue").addEventListener("click", (e) => {
    const card = (e.target as HTMLElement).closest?.(".q-card") as HTMLElement | null;
    if (card) playTrack(Number(card.dataset.i)); // resume that file (if enabled)
  });
  $("#queue-list").addEventListener("click", (e) => {
    const row = (e.target as HTMLElement).closest?.(".q-row") as HTMLElement | null;
    if (row) playTrack(Number(row.dataset.i));
  });
}

function wireAudio() {
  audioEl.addEventListener("play", updatePlayPauseIcon);
  audioEl.addEventListener("pause", updatePlayPauseIcon);
  audioEl.addEventListener("ended", () => {
    if (repeatMode === "one") {
      playTrack(audioTrack, 0); // replay the same file
      return;
    }
    let next = audioTrack + 1;
    if (next >= audioNames.length) {
      if (repeatMode === "all") next = 0; // loop the queue
      else return void persistAudioPos();
    }
    // another file mapped to the SAME chapter always continues; crossing into a
    // different chapter's audio only continues when auto-advance is on.
    const sameChapter =
      audioMap[next] != null && audioMap[next] >= 0 && audioMap[next] === audioMap[audioTrack];
    if (repeatMode === "all" || audioContinuous || settings.autoAdvance || sameChapter)
      playTrack(next);
    else persistAudioPos();
  });
  audioEl.addEventListener("timeupdate", () => {
    if (playerMode !== "audio") return;
    const d = audioEl.duration || 0;
    if (d) {
      const seek = $<HTMLInputElement>("#pb-seek");
      seek.value = String(Math.round((audioEl.currentTime / d) * 1000));
      updateRangeFill(seek);
    }
    $("#pb-cur").textContent = fmtTime(audioEl.currentTime);
    $("#pb-dur").textContent = fmtTime(d);
    window.clearTimeout(audioSaveTimer);
    audioSaveTimer = window.setTimeout(persistAudioPos, 1000);
  });

  const onAudioFiles = async (e: Event) => {
    const input = e.target as HTMLInputElement;
    const files = [...(input.files || [])];
    input.value = "";
    await ingestAudio(files);
  };
  $<HTMLInputElement>("#audio-input").addEventListener("change", onAudioFiles);
  $<HTMLInputElement>("#audio-folder-input").addEventListener("change", onAudioFiles);

  // audiobook source chooser (folder vs files)
  $("#src-folder").addEventListener("click", pickAudioFolder);
  $("#src-files").addEventListener("click", pickAudioFiles);
  $("#src-cancel").addEventListener("click", () => ($("#audio-src-sheet").hidden = true));
  $("#audio-src-sheet").addEventListener("click", (e) => {
    if (e.target === $("#audio-src-sheet")) $("#audio-src-sheet").hidden = true;
  });

  // Android native folder picker → list of {name, path}; read each into a File
  window.addEventListener("audio-folder", async (e) => {
    let list: { name: string; path: string }[] = [];
    try {
      list = JSON.parse((e as CustomEvent).detail);
    } catch {
      /* ignore */
    }
    const files: File[] = [];
    for (const it of list) {
      const buf = await readFileBytes(it.path);
      if (buf) files.push(new File([buf], it.name));
    }
    await ingestAudio(files);
  });
}

// Route imported audio to the open book (play) or the details page being edited.
async function ingestAudio(files: File[]) {
  if (!files.length) return;
  if (audioImportTarget === "details" && detailsId) {
    const id = detailsId;
    const names = await storeAudio(id, files);
    audioImportTarget = "play";
    if (names) {
      if (id === currentId) audioNames = names;
      const rec = await getBook(id);
      if (rec) openDetails(rec); // refresh the details page
    }
  } else {
    await importAudio(files);
  }
}

// ---------------------------------------------------------------------------
// Shared player controls (dispatch to TTS or audio by mode)
// ---------------------------------------------------------------------------

function ttsSkip(dir: number) {
  if (!view?.tts) return;
  cancelSpeech();
  const ssml = dir < 0 ? view.tts.prev() : view.tts.next();
  if (ssml) speakSSML(ssml);
}

async function ttsSeekFraction(frac: number) {
  if (!view) return;
  cancelSpeech();
  await view.goToFraction(frac);
  await new Promise((r) => setTimeout(r, 300));
  view.tts = null;
  if (await ensureTTS()) {
    let ssml: string | undefined;
    try {
      ssml = view.tts.from(view.lastLocation.range);
    } catch {
      ssml = view.tts.start();
    }
    speakSSML(ssml);
  }
}

// --- player actions (shared by the on-screen bar AND the Media Session) ---
function playerTogglePlay() {
  if (playerMode === "tts") pauseResumeTTS();
  else if (playerMode === "audio")
    audioEl.paused ? audioEl.play().catch(() => {}) : audioEl.pause();
  updatePlayPauseIcon();
}
function playerBack() {
  if (playerMode === "audio") audioEl.currentTime = Math.max(0, audioEl.currentTime - 10);
  else if (playerMode === "tts") ttsSkip(-1);
}
function playerFwd() {
  if (playerMode === "audio")
    audioEl.currentTime = Math.min(audioEl.duration || 0, audioEl.currentTime + 10);
  else if (playerMode === "tts") ttsSkip(1);
}
function playerPrev() {
  if (playerMode === "audio") playTrack(audioTrack - 1);
  else if (playerMode === "tts") ttsSkip(-1);
}
function playerNext() {
  if (playerMode === "audio") playTrack(audioTrack + 1);
  else if (playerMode === "tts") ttsSkip(1);
}
function playerStop() {
  if (playerMode === "tts") stopTTS();
  else {
    persistAudioPos();
    stopAudio();
  }
}

// ---------------------------------------------------------------------------
// Media Session — lets headphone / lock-screen / Bluetooth buttons control us
// ---------------------------------------------------------------------------

const ttsSilence = $<HTMLAudioElement>("#tts-silence");
let silenceReady = false;

// a looping silent track keeps the OS media session alive while TTS speaks
function ensureSilence() {
  if (silenceReady) return;
  const rate = 8000;
  const n = rate; // 1 second
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
  };
  str(0, "RIFF");
  v.setUint32(4, 36 + n * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, n * 2, true);
  ttsSilence.src = URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
  silenceReady = true;
}

function setMediaState(playing: boolean) {
  if ("mediaSession" in navigator) {
    try {
      navigator.mediaSession.playbackState = playing ? "playing" : "paused";
    } catch {
      /* ignore */
    }
  }
}

function setMediaMetadata(chapter: string) {
  if (!("mediaSession" in navigator) || typeof MediaMetadata === "undefined") return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: chapter,
      album: bookTitleEl.textContent || "Reader",
      artist: "Reader",
    });
  } catch {
    /* ignore */
  }
}

function setupMediaSession() {
  if (!("mediaSession" in navigator)) return;
  const ms = navigator.mediaSession;
  const set = (a: MediaSessionAction, fn: () => void) => {
    try {
      ms.setActionHandler(a, fn);
    } catch {
      /* unsupported action */
    }
  };
  set("play", playerTogglePlay);
  set("pause", playerTogglePlay);
  set("stop", playerStop);
  set("seekbackward", playerBack);
  set("seekforward", playerFwd);
  set("previoustrack", playerPrev);
  set("nexttrack", playerNext);
}

// Paint the filled portion of a range input (WebKit has no native progress fill).
function updateRangeFill(el: HTMLInputElement) {
  const min = parseFloat(el.min || "0");
  const max = parseFloat(el.max || "100");
  const v = parseFloat(el.value || "0");
  const pct = max > min ? ((v - min) / (max - min)) * 100 : 0;
  el.style.setProperty("--pct", `${Math.max(0, Math.min(100, pct))}%`);
}

// Refresh the coloured fill on every range input currently in the DOM.
function initRangeFills(root: ParentNode = document) {
  root.querySelectorAll<HTMLInputElement>('input[type="range"]').forEach(updateRangeFill);
}

// --- Repeat mode (audiobook) ---------------------------------------------
type RepeatMode = "none" | "one" | "all";
let repeatMode: RepeatMode =
  (localStorage.getItem("audioRepeat") as RepeatMode) || "none";

const REPEAT_ICON: Record<RepeatMode, string> = {
  none: "M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z",
  all: "M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z",
  one: "M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4zm-4-2V9h-1l-2 1v1h1.5v4H13z",
};
const REPEAT_LABEL: Record<RepeatMode, string> = {
  none: "No repeat",
  all: "Repeat all",
  one: "Repeat one",
};

function syncRepeatUi() {
  const btn = $("#pb-repeat");
  const svg = btn.querySelector("svg path");
  if (svg) svg.setAttribute("d", REPEAT_ICON[repeatMode]);
  btn.classList.toggle("on", repeatMode !== "none");
  $("#pb-repeat-label").textContent = REPEAT_LABEL[repeatMode];
}

function cycleRepeat() {
  repeatMode = repeatMode === "none" ? "all" : repeatMode === "all" ? "one" : "none";
  localStorage.setItem("audioRepeat", repeatMode);
  syncRepeatUi();
}

function closePlayerMore() {
  $("#player-more").hidden = true;
}

function wirePlayer() {
  wireAudio();
  setupMediaSession();
  // keep every slider's coloured fill in sync as it changes
  document.addEventListener("input", (e) => {
    const t = e.target as HTMLElement;
    if (t instanceof HTMLInputElement && t.type === "range") updateRangeFill(t);
  });
  $("#pb-play").addEventListener("click", playerTogglePlay);
  $("#pb-back").addEventListener("click", playerBack);
  $("#pb-fwd").addEventListener("click", playerFwd);
  $("#pb-stop").addEventListener("click", playerStop); // TTS bar
  $("#pb-prev").addEventListener("click", playerPrev);
  $("#pb-next").addEventListener("click", playerNext);
  $("#pb-queue-expand").addEventListener("click", openQueueSheet);
  wireQueueSheet();

  // audiobook "more" sheet: repeat + speed (row 1), prev/stop/next (row 2), resume
  $("#pb-more").addEventListener("click", () => {
    syncRepeatUi();
    $<HTMLInputElement>("#pm-resume").checked = audioResume;
    $("#player-more").hidden = false;
  });
  $("#pm-close").addEventListener("click", closePlayerMore);
  $("#player-more").addEventListener("click", (e) => {
    if (e.target === $("#player-more")) closePlayerMore();
  });
  $("#pm-stop").addEventListener("click", () => {
    closePlayerMore();
    playerStop();
  });
  $("#pm-speed").addEventListener("click", openSpeedMenu);
  $("#pb-repeat").addEventListener("click", cycleRepeat);
  $<HTMLInputElement>("#pm-resume").addEventListener("change", (e) => {
    audioResume = (e.target as HTMLInputElement).checked;
    localStorage.setItem("audioResume", audioResume ? "1" : "0");
  });
  $<HTMLInputElement>("#pb-seek").addEventListener("input", (e) => {
    const frac = Number((e.target as HTMLInputElement).value) / 1000;
    if (playerMode === "audio") {
      const d = audioEl.duration || 0;
      if (d) audioEl.currentTime = frac * d;
    } else if (playerMode === "tts") {
      ttsSeekFraction(frac);
    }
  });

  // compact speed: a pill that opens the YouTube-style speed sheet
  $("#pb-speed-btn").addEventListener("click", openSpeedMenu);
  const slider = $<HTMLInputElement>("#ss-slider");
  // slider runs in position-space (0..1000); speed is exponential off it
  slider.addEventListener("input", () => previewSpeed(posToSpeed(+slider.value)));
  slider.addEventListener("change", () => setSpeed(posToSpeed(+slider.value)));
  $("#ss-minus").addEventListener("click", () => nudgeSpeedPos(-30));
  $("#ss-plus").addEventListener("click", () => nudgeSpeedPos(30));
  document.querySelectorAll<HTMLElement>("#speed-sheet .ss-presets button").forEach((b) =>
    b.addEventListener("click", () => setSpeed(parseFloat(b.dataset.rate || "1") || 1)),
  );
  $("#ss-close").addEventListener("click", closeSpeedMenu);
  $("#speed-sheet").addEventListener("click", (e) => {
    if (e.target === $("#speed-sheet")) closeSpeedMenu();
  });
}

function currentSpeed(): number {
  return playerMode === "audio" ? audioRate : settings.ttsRate || 1;
}

// Reflect a speed value in the sheet UI without committing to the engine.
function previewSpeed(v: number) {
  $("#ss-value").textContent = v.toFixed(2);
  setSpeedLabel(v);
}

// Exponential speed slider: position 0..1000 maps to 0.05x .. 1x (middle) .. 10x.
// Two log segments so 1x sits exactly at the centre.
const SPEED_MIN = 0.05;
const SPEED_MAX = 10;
function posToSpeed(pos: number): number {
  const t = Math.max(0, Math.min(1, pos / 1000));
  const v =
    t <= 0.5
      ? SPEED_MIN * Math.pow(1 / SPEED_MIN, t * 2) // 0.05 → 1
      : Math.pow(SPEED_MAX, (t - 0.5) * 2); //         1 → 10
  return Math.round(v * 100) / 100;
}
function speedToPos(v: number): number {
  v = Math.max(SPEED_MIN, Math.min(SPEED_MAX, v));
  const t =
    v <= 1
      ? 0.5 * (Math.log(v / SPEED_MIN) / Math.log(1 / SPEED_MIN))
      : 0.5 + 0.5 * (Math.log10(v) / Math.log10(SPEED_MAX));
  return Math.round(t * 1000);
}

function nudgeSpeedPos(deltaPos: number) {
  const slider = $<HTMLInputElement>("#ss-slider");
  const pos = Math.max(0, Math.min(1000, +slider.value + deltaPos));
  setSpeed(posToSpeed(pos));
}

function setSpeed(v: number) {
  v = Math.round(Math.min(SPEED_MAX, Math.max(SPEED_MIN, v)) * 100) / 100;
  if (playerMode === "audio") {
    audioRate = v;
    audioEl.playbackRate = v;
    localStorage.setItem("audioRate", String(v));
  } else if (playerMode === "tts") {
    settings.ttsRate = v;
    commit();
    if (ttsPlaying && view?.tts) {
      cancelSpeech();
      speakSSML(view.tts.resume());
    }
  }
  const slider = $<HTMLInputElement>("#ss-slider");
  slider.value = String(speedToPos(v));
  updateRangeFill(slider);
  previewSpeed(v);
}

function openSpeedMenu() {
  const slider = $<HTMLInputElement>("#ss-slider");
  slider.value = String(speedToPos(currentSpeed()));
  updateRangeFill(slider);
  previewSpeed(currentSpeed());
  $("#speed-sheet").hidden = false;
}
function closeSpeedMenu() {
  $("#speed-sheet").hidden = true;
}

// ---------------------------------------------------------------------------
// Play source menu (▶ → Text-to-speech / Audiobook)
// ---------------------------------------------------------------------------

function openPlayMenu() {
  const menu = $("#play-menu");
  const r = $("#btn-tts").getBoundingClientRect();
  menu.hidden = false;
  menu.style.top = r.bottom + 6 + "px";
  menu.style.right = window.innerWidth - r.right + "px";
}
function closePlayMenu() {
  $("#play-menu").hidden = true;
}

// The ▶ toolbar button: pause/resume TTS if it's running, else choose a source.
function onPlayButton() {
  if (ttsActive) {
    pauseResumeTTS();
    return;
  }
  if ($("#play-menu").hidden) openPlayMenu();
  else closePlayMenu();
}

// ---------------------------------------------------------------------------
// Reader
// ---------------------------------------------------------------------------

function contentCSS(s: Settings): string {
  const c = THEME_COLORS[s.theme];
  let fontRule = "";
  if (isBundled(s.font)) {
    const fam = familyFor(s.font);
    if (fam) fontRule = `font-family: '${fam}', serif !important;`;
  } else if (s.font) {
    fontRule = `font-family: ${s.font} !important;`;
  }
  // In scroll mode, add trailing space after the last line so the end of a
  // section can be scrolled up toward the middle instead of sitting at the
  // very bottom edge. (px, since vh is unreliable inside the sized iframe.)
  const trail =
    s.flow === "scrolled"
      ? `body::after{content:"";display:block;height:${Math.round(
          (viewer.clientHeight || 600) * 0.5,
        )}px;}`
      : "";
  return `
    ${bundledFontFace}
    @namespace epub "http://www.idpf.org/2007/ops";
    html {
      color: ${c.color};
      background: ${c.bg};
      font-size: ${s.fontSize}%;
    }
    body {
      color: ${c.color};
      background: ${c.bg};
      ${fontRule}
      line-height: ${s.lineHeight};
    }
    p, li, blockquote, dd {
      line-height: ${s.lineHeight};
      text-align: ${s.textAlign};
      -webkit-hyphens: ${s.hyphenate ? "auto" : "manual"};
      hyphens: ${s.hyphenate ? "auto" : "manual"};
      -webkit-hyphenate-limit-before: 3;
      -webkit-hyphenate-limit-after: 2;
      /* a word longer than the column still breaks instead of overflowing */
      overflow-wrap: break-word;
    }
    /* don't override an explicit alignment baked into the book */
    [align="left"] { text-align: left; }
    [align="right"] { text-align: right; }
    [align="center"] { text-align: center; }
    [align="justify"] { text-align: justify; }
    a:link, a:visited { color: ${ACCENT}; }
    img { max-width: 100%; height: auto; }
    .reader-tts-hl { border-radius: 2px; }
    html { scrollbar-width: thin; scrollbar-color: rgba(127,127,127,0.45) transparent; }
    ::-webkit-scrollbar { width: 8px; height: 8px; }
    ::-webkit-scrollbar-track { background: transparent; }
    ::-webkit-scrollbar-thumb {
      border-radius: 8px;
      background: ${THEME_SCROLLBAR[settings.theme] || THEME_SCROLLBAR.light};
      background-clip: padding-box;
      border: 2px solid transparent;
    }
    ${trail}
  `;
}

// Per-theme scrollbar thumb tone (mirrors --scroll-thumb in styles.css) so the
// reader iframe's scrollbar matches the app — distinct from the seek gradient.
const THEME_SCROLLBAR: Record<string, string> = {
  light: "rgba(45, 212, 191, 0.6)",
  paper: "rgba(100, 116, 139, 0.5)",
  sepia: "rgba(120, 53, 15, 0.45)",
  gray: "rgba(71, 85, 105, 0.55)",
  dark: "rgba(148, 163, 184, 0.5)",
  nord: "rgba(216, 222, 233, 0.4)",
  solarizeddark: "rgba(147, 161, 161, 0.45)",
  black: "rgba(130, 130, 130, 0.55)",
  solarizedlight: "rgba(88, 110, 117, 0.45)",
  mint: "rgba(37, 51, 42, 0.4)",
  rose: "rgba(74, 52, 56, 0.4)",
  dusk: "rgba(224, 214, 200, 0.4)",
  midnight: "rgba(203, 213, 225, 0.4)",
  ocean: "rgba(207, 227, 230, 0.4)",
};

// @font-face for the currently-selected bundled font (loaded lazily, base64).
let bundledFontFace = "";
async function ensureFontFace() {
  bundledFontFace = isBundled(settings.font)
    ? await fontFaceCSS(settings.font)
    : "";
  applyReaderStyles();
}

function applyReaderStyles() {
  if (!view) return;
  try {
    view.renderer.setStyles?.(contentCSS(settings));
  } catch {
    /* ignore */
  }
}

// Margins are applied to our container (foliate overwrites the book body's
// padding/margin inline with !important, so styling it there has no effect).
function applyMargins() {
  const s = settings;
  viewer.style.padding = `${s.marginTop}px ${s.marginRight}px ${s.marginBottom}px ${s.marginLeft}px`;
}

function applyFlow() {
  try {
    view?.renderer.setAttribute("flow", settings.flow);
  } catch {
    /* ignore */
  }
}

async function openBook(record: BookRecord) {
  // freed-up book? fetch its bytes back from the cloud before opening
  if (record.evicted || (isCloudSynced(record.id) && !record.data.byteLength)) {
    bookTitleEl.textContent = "Fetching from cloud…";
    const ok = await ensureBookData(record.id);
    if (!ok) {
      alert("Couldn't fetch this book from the cloud. Connect & sync, then try again.");
      return;
    }
    record = (await getBook(record.id)) || record;
  }
  // text / code / markdown files open in the universal viewer, not the reader
  if (isTextFile(record.fileName)) {
    const text = new TextDecoder().decode(record.data);
    openTextFile(record.fileName, text, record.id.startsWith("once:") ? null : record.id);
    return;
  }
  stopTTS();
  stopAudio();
  // a prior sync may have stashed state for this book before it existed locally
  if (await applyPendingState(record.id)) {
    record = (await getBook(record.id)) || record;
  }
  audioNames = await getAudioTracks(record.id);
  audioTrack = 0;
  trackDurations.length = 0;
  audioContinuous = loadAudioContinuous(record.id);
  // tear down any existing view
  if (view) {
    try {
      view.close();
    } catch {
      /* ignore */
    }
    view.remove();
    view = null;
  }
  viewer.innerHTML = "";

  currentId = record.id;
  bookTitleEl.textContent = record.title || "Reader";
  bookmarks = record.bookmarks ?? [];
  annotations = record.annotations ?? [];

  view = document.createElement("foliate-view");
  viewer.append(view);

  const file = new File([record.data], record.fileName || record.title || "book");
  try {
    await view.open(file);
  } catch (e) {
    console.error(e);
    alert("Sorry, this file couldn't be opened.");
    return;
  }

  applyFlow();
  applyReaderStyles();
  applyMargins();
  ensureFontFace();

  setupAnnotations();

  // persist position + progress as the reader moves
  view.addEventListener("relocate", (e: any) => {
    hideSelPopup();
    const { cfi, fraction } = e.detail || {};
    if (cfi) {
      savePos(record.id, cfi);
      persistPosition(cfi, fraction ?? 0);
    }
    updateProgressLabel(fraction ?? 0);
    // when reading aloud, the player bar shows reading progress
    if (playerMode === "tts") {
      const f = fraction ?? 0;
      $<HTMLInputElement>("#pb-seek").value = String(Math.round(f * 1000));
      $("#pb-cur").textContent = Math.round(f * 100) + "%";
    }
  });

  // each loaded section: keys, tap-to-toggle bars, wheel fix, text selection
  view.addEventListener("load", (e: any) => {
    const doc: Document = e.detail.doc;
    const index: number = e.detail.index;
    doc.addEventListener("keyup", onKey);
    doc.addEventListener("pointerup", () => onSelection(index, doc));

    // the page is in its own frame: a tap on it while ⋮ More is open only closes the menu (no bar toggle, no link)
    doc.addEventListener(
      "click",
      (ev) => {
        if ($("#tb-more").hidden) return;
        ev.stopPropagation();
        ev.preventDefault();
        closeTbMore();
      },
      true,
    );
    // tap on the page (not a link) toggles the bars in immersive mode
    doc.addEventListener("click", (ev) => {
      const a = (ev.target as HTMLElement)?.closest?.("a");
      if (!a) toggleChrome();
    });

    // WKWebView (Tauri desktop) doesn't chain wheel from the content iframe to
    // foliate's scroll container — forward it manually in scrolled mode.
    if (desktopAvailable) {
      let scroller: HTMLElement | null = null;
      doc.addEventListener(
        "wheel",
        (ev: WheelEvent) => {
          if (settings.flow !== "scrolled") return;
          if (!scroller) {
            const iframe = doc.defaultView?.frameElement as HTMLElement | null;
            scroller = scrollableAncestor(iframe);
          }
          if (scroller) {
            scroller.scrollTop += ev.deltaY;
            scroller.scrollLeft += ev.deltaX;
            ev.preventDefault();
          }
        },
        { passive: false },
      );
    }
  });

  // restore last position (or jump to the start of the text for a new book)
  await view.init({
    lastLocation: loadPos(record.id) || record.cfi || undefined,
    showTextStart: true,
  });

  buildTOC();
  buildBookmarks();
  buildHighlights();
  await loadAudioMap();
  await setLastOpened(record.id);
  closeOverlays();
  setReading(true); // full screen: no tabs until the book is closed
  acquireWake();
  applyChromeMode();
}

// Walk up from an element to the nearest scrollable ancestor (works inside
// foliate's shadow DOM since element references cross the boundary).
function scrollableAncestor(el: HTMLElement | null): HTMLElement | null {
  let n = el;
  while (n && n.parentElement) {
    n = n.parentElement;
    const oy = getComputedStyle(n).overflowY;
    if (oy === "auto" || oy === "scroll") return n;
  }
  return null;
}

function onKey(e: KeyboardEvent) {
  if (e.key === "ArrowLeft") view?.goLeft();
  else if (e.key === "ArrowRight") view?.goRight();
  else if (settings.mediaKeys && e.key === "F7") view?.prev();
  else if (settings.mediaKeys && e.key === "F9") view?.next();
}

let saveTimer: number | undefined;
function persistPosition(cfi: string, progress: number) {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(async () => {
    if (!currentId) return;
    const rec = await getBook(currentId);
    if (!rec) return;
    rec.cfi = cfi;
    rec.progress = progress;
    rec.lastOpened = Date.now();
    await saveBook(rec);
    markDirty();
  }, 400);
}

function updateProgressLabel(fraction: number) {
  progressLabel.textContent =
    fraction > 0 ? Math.round(fraction * 100) + "%" : "–";
}

// ---------------------------------------------------------------------------
// Metadata helpers (foliate returns language-maps / arrays)
// ---------------------------------------------------------------------------

function formatLangMap(x: any): string {
  if (!x) return "";
  if (typeof x === "string") return x;
  const keys = Object.keys(x);
  return keys.length ? x[keys[0]] : "";
}

function formatContributor(c: any): string {
  if (!c) return "";
  if (Array.isArray(c)) return c.map(formatContributor).filter(Boolean).join(", ");
  if (typeof c === "string") return c;
  return formatLangMap(c.name);
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.readAsDataURL(blob);
  });
}

// ---------------------------------------------------------------------------
// Importing books
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Universal text / code viewer
// ---------------------------------------------------------------------------

let cvFile = "";
let cvText = "";
let cvKind: ViewKind = "code";
let cvBookId: string | null = null;
let cvView: "rendered" | "source" = "source";

function openTextFile(fileName: string, text: string, bookId: string | null) {
  stopTTS();
  stopAudio();
  cvFile = fileName;
  cvText = text;
  cvKind = viewKind(fileName);
  cvBookId = bookId;
  cvView = cvKind === "code" ? "source" : "rendered";
  $("#cv-title").textContent = fileName;
  $("#cv-toggle").hidden = cvKind === "code"; // only md/html get a rendered view
  $("#cv-save").hidden = false;
  setReading(true);
  openOverlay(codeviewEl);
  renderCodeView();
}

function renderCodeView() {
  const rendered = $("#cv-rendered-wrap");
  const source = $("#cv-source");
  document
    .querySelectorAll<HTMLElement>("#cv-toggle .cv-seg")
    .forEach((b) => b.classList.toggle("on", b.dataset.view === cvView));
  if (cvView === "rendered") {
    destroyCode();
    source.hidden = true;
    rendered.hidden = false;
    renderInto($<HTMLIFrameElement>("#cv-rendered"), cvText, cvKind);
  } else {
    rendered.hidden = true;
    source.hidden = false;
    source.innerHTML = "";
    void mountCode(source, cvText, cvFile);
  }
}

async function saveCodeView() {
  if (cvView === "source") cvText = getCode();
  if (cvBookId) {
    const rec = await getBook(cvBookId);
    if (rec) {
      rec.data = new TextEncoder().encode(cvText).buffer as ArrayBuffer;
      await saveBook(rec);
      $("#cv-save").title = "Saved ✓";
      window.setTimeout(() => ($("#cv-save").title = "Save"), 2000);
    }
  } else {
    const blob = new Blob([cvText], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = cvFile;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
}

function wireCodeView() {
  $("#cv-back").addEventListener("click", () => {
    destroyCode();
    openLibrary();
  });
  $("#cv-save").addEventListener("click", saveCodeView);
  document.querySelectorAll<HTMLElement>("#cv-toggle .cv-seg").forEach((b) =>
    b.addEventListener("click", () => {
      const next = b.dataset.view as "rendered" | "source";
      if (next === cvView) return;
      if (cvView === "source") cvText = getCode(); // keep edits when switching away
      cvView = next;
      renderCodeView();
    }),
  );
  // open-mode chooser
  $("#om-add").addEventListener("click", () => {
    $("#open-mode-sheet").hidden = true;
    if (pendingOpen) void importBytes(pendingOpen.fileName, pendingOpen.data, true);
    pendingOpen = null;
  });
  $("#om-once").addEventListener("click", () => {
    $("#open-mode-sheet").hidden = true;
    if (pendingOpen) void openTransient(pendingOpen.fileName, pendingOpen.data);
    pendingOpen = null;
  });
  $("#om-cancel").addEventListener("click", () => {
    $("#open-mode-sheet").hidden = true;
    pendingOpen = null;
  });
  $("#open-mode-sheet").addEventListener("click", (e) => {
    if (e.target === $("#open-mode-sheet")) {
      $("#open-mode-sheet").hidden = true;
      pendingOpen = null;
    }
  });
}

// Ask whether to add an opened file to the library or just view it once.
let pendingOpen: { fileName: string; data: ArrayBuffer } | null = null;
function chooseAndOpen(fileName: string, data: ArrayBuffer) {
  pendingOpen = { fileName, data };
  $("#om-title").textContent = fileName;
  $("#om-note").textContent = isTextFile(fileName)
    ? "Add it to your library, or just view it this once."
    : "Add this to your library, or open it once without saving.";
  $("#open-mode-sheet").hidden = false;
}

// View a file once without saving it to the library.
async function openTransient(fileName: string, data: ArrayBuffer) {
  if (isTextFile(fileName)) {
    openTextFile(fileName, new TextDecoder().decode(data), null);
    return;
  }
  await openBook({
    id: `once:${fileName}-${data.byteLength}`,
    fileName,
    title: fileName.replace(/\.[^.]+$/, ""),
    author: "",
    data,
    addedAt: Date.now(),
    lastOpened: Date.now(),
  } as BookRecord);
}

async function importFile(file: File, open = true) {
  await importBytes(file.name, await file.arrayBuffer(), open);
}

setBookImporter((fileName, data) => importBytes(fileName, data, false)); // books that arrive over Wi-Fi

async function importBytes(fileName: string, data: ArrayBuffer, open = true) {
  const id = `${fileName}-${data.byteLength}`;

  // already in library? just (optionally) open it
  const existing = await getBook(id);
  if (existing) {
    existing.lastOpened = Date.now();
    await saveBook(existing);
    await refreshLibrary();
    if (open) await openBook(existing);
    return;
  }

  // parse metadata + cover without rendering
  const file = new File([data], fileName);
  let title = fileName.replace(/\.[^.]+$/, "");
  let author = "Unknown";
  let cover: string | undefined;
  try {
    const book: any = await makeBook(file);
    title = formatLangMap(book.metadata?.title) || title;
    author = formatContributor(book.metadata?.author) || "Unknown";
    const blob = await book.getCover?.();
    if (blob) cover = await blobToDataUrl(blob);
  } catch (e) {
    console.error(e);
  }

  const now = Date.now();
  const record: BookRecord = {
    id,
    fileName,
    title,
    author,
    cover,
    data,
    folder: currentFolder, // land in the folder you're viewing
    addedAt: now,
    lastOpened: now,
  };
  await saveBook(record);
  await refreshLibrary();
  if (open) await openBook(record);
}

// Open a file by filesystem path (from a file association / "Open with").
async function openPath(path: string) {
  const data = await readFileBytes(path);
  if (!data) return;
  const name = path.split(/[\\/]/).pop() || "book";
  chooseAndOpen(name, data);
}

// ---------------------------------------------------------------------------
// Library UI
// ---------------------------------------------------------------------------

let currentFolder = ""; // "" = root, else "Fiction/SciFi"

const folderName = (path: string) => path.split("/").pop() || path;
const parentOf = (path: string) => path.split("/").slice(0, -1).join("/");
const childPath = (parent: string, name: string) => (parent ? `${parent}/${name}` : name);

// immediate sub-folders of `parent`, from the explicit folder list + book folders
function childFolders(parent: string, allFolders: string[], books: BookRecord[]): string[] {
  const all = new Set(allFolders);
  for (const b of books) if (b.folder) all.add(b.folder);
  const prefix = parent ? parent + "/" : "";
  const kids = new Set<string>();
  for (const f of all) {
    if (parent ? f.startsWith(prefix) && f !== parent : true) {
      const rest = parent ? f.slice(prefix.length) : f;
      if (rest) kids.add(prefix + rest.split("/")[0]);
    }
  }
  return [...kids].sort();
}

/** A card part that opens something: reachable with Tab, opened with Enter or Space, named for screen readers (antislop R-39). */
function makeOpenable(el: HTMLElement, label: string, open: () => void) {
  el.setAttribute("role", "button");
  el.tabIndex = 0;
  el.setAttribute("aria-label", label);
  el.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      open();
    }
  });
}
/** A book without cover art: one solid book-cloth colour picked from its title (DESIGN.md → Palette). */
const COVER_COLORS = ["#1f4e5f", "#6b2a30", "#2f4a2a", "#23395b", "#6b3d1f", "#4a4a4a", "#5a3a5e", "#7a5a12"];
/** Drive's thumbnail over the book-cloth cover of a book not downloaded yet; it removes itself when it cannot load
 *  (an expired link while offline, no thumbnail), so the title on the cloth shows. */
function shelfThumb(cover: HTMLElement, thumb?: string) {
  if (!thumb || !/^https:\/\//.test(thumb)) return;
  const img = document.createElement("img");
  img.className = "shelf-thumb";
  img.alt = "";
  img.loading = "lazy";
  img.decoding = "async";
  img.referrerPolicy = "no-referrer";
  img.src = thumb.replace(/=s\d+$/, "=s400"); // a sharper picture than the 220 px default
  img.addEventListener("error", () => img.remove());
  img.addEventListener("load", () => {
    // Drive sends a tiny grey icon for files it cannot picture: keep the cloth then
    if (img.naturalWidth < 60) img.remove();
    else cover.classList.add("has-thumb");
  });
  cover.appendChild(img);
}
function coverStyle(title: string): string {
  let h = 0;
  for (const ch of title) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `style="--cover:${COVER_COLORS[h % COVER_COLORS.length]}"`;
}
/** The books show on the Library's main screen (study.ts puts #books-pane there) or in the Books overlay. */
const booksShown = () => !!document.getElementById("books-pane")?.closest("#books-slot") || libraryEl.classList.contains("open");
// Library's main screen shows the books: draw them, in the grid or list view the reader picked
window.addEventListener("reader-books-shown", () => {
  let v = "grid";
  try {
    v = localStorage.getItem("books:view") || "grid";
  } catch {
    /* private mode */
  }
  bookGrid.classList.toggle("list", v === "list");
  void refreshLibrary();
});
window.addEventListener("reader-open-file", () => fileInput.click());
document.getElementById("btn-add-book")?.addEventListener("click", () => fileInput.click());
/** Where a book is: on this device, in Drive, on other devices (docs/SYNC-DESIGN.md §4). */
function locationLine(b: { id: string; evicted?: boolean }): string {
  const parts: string[] = [];
  parts.push(b.evicted ? `<span title="Freed up on this device; opens from Drive">${icon("cloud")} In Drive</span>` : `<span title="The file is on this device">✓ Here</span>`);
  if (!b.evicted && isCloudSynced(b.id)) parts.push(`<span title="Also in the Drive book library">${icon("cloud")} Drive</span>`);
  const inFolder = localItems().find((x) => x.id === b.id);
  if (inFolder) parts.push(`<span title="${escapeHtml(inFolder.rel)}">${icon("folder")} ${escapeHtml(labelOf(inFolder.source))}</span>`);
  for (const d of devicesWith(b.id)) parts.push(`<span title="Also on ${escapeHtml(d.device)}">${KIND_ICON[d.kind]} ${escapeHtml(d.device)}</span>`);
  return parts.join(" · ");
}

/** Books that exist only on other devices: listed so you know they exist and where. */
function renderElsewhere(localIds: Set<string>) {
  bookGrid.querySelectorAll(".elsewhere-head, .book-card.remote").forEach((n) => n.remove());
  if (currentFolder) return;
  const list = elsewhere(new Set([...localIds, ...localItems().map((x) => x.id), ...shelfItems().map((x) => x.id)]));
  if (!list.length) return;
  const head = document.createElement("div");
  head.className = "elsewhere-head";
  head.innerHTML = `<b>On other devices</b> <span>${list.length} book${list.length === 1 ? "" : "s"} not on this device. Get one over the same Wi-Fi, or add it to Drive from that device.</span>`;
  bookGrid.appendChild(head);
  for (const { item, on } of list) {
    const card = document.createElement("div");
    card.className = "book-card remote";
    const where = on.map((d) => `${KIND_ICON[d.kind]} ${escapeHtml(d.device)}`).join(", ");
    card.innerHTML = `
      <div class="cover" ${coverStyle(item.title)}><span>${escapeHtml(item.title)}</span><span class="remote-badge">${on.length === 1 ? `Only on ${escapeHtml(on[0].device)}` : "Other devices"}</span></div>
      <div class="meta">
        <div class="t">${escapeHtml(item.title)}</div>
        <div class="a">${escapeHtml(item.type.toUpperCase())} · ${Math.max(1, Math.round(item.size / 1e6))} MB</div>
        <div class="loc">${where}</div>
      </div>
      <button class="open-btn ghost lan-get" data-lan-get="${escapeHtml(item.id)}" data-from="${escapeHtml(on[0].device)}">Get over Wi-Fi</button>`;
    card.querySelector(".lan-get")!.addEventListener("click", () => window.dispatchEvent(new CustomEvent("reader-lan-get", { detail: { id: item.id, from: on[0].device, title: item.title } })));
    bookGrid.appendChild(card);
  }
}
let libToastTimer = 0;
/** A short message at the bottom of the Library (folders, Wi-Fi copies). */
function showToast(msg: string) {
  let el = document.getElementById("lib-toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "lib-toast";
    el.className = "lib-toast";
    el.setAttribute("role", "status");
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(libToastTimer);
  libToastTimer = window.setTimeout(() => (el!.hidden = true), 4000);
}

/** Folders on this device: a bar with each folder, and cards for folder books not yet in the app. */
function renderFolders(localIds: Set<string>) {
  bookGrid.querySelectorAll(".lf-bar, .book-card.local").forEach((n) => n.remove());
  if (currentFolder || !foldersAvailable()) return;
  const srcs = localSources();
  const bar = document.createElement("div");
  bar.hidden = !srcs.length; // adding a folder is in the "＋ Add" menu
  bar.className = "lf-bar";
  bar.innerHTML =
    srcs.map((s) => `<span class="lf-chip">${icon("folder")} ${escapeHtml(s.label)} <small>${localItems().filter((i) => i.source === s.id).length}</small><button class="lf-x" data-lf-rm="${escapeHtml(s.id)}" title="Stop showing this folder (files stay where they are)" aria-label="Remove folder ${escapeHtml(s.label)}">✕</button></span>`).join("") +
    (srcs.length ? `<button class="open-btn ghost lf-btn" data-lf="rescan" title="List the folders again" aria-label="List the folders on this device again">↻</button>` : "");
  bar.addEventListener("click", async (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>("[data-lf],[data-lf-rm]");
    if (!t) return;
    try {
      if (t.dataset.lfRm) removeFolder(t.dataset.lfRm);
      else showToast(await rescan());
    } catch (err: any) {
      showToast(err?.message || String(err));
    }
  });
  bookGrid.prepend(bar);
  const extra = localItems().filter((i) => !localIds.has(i.id) && !bundleOfFile(i.fileName));
  for (const it of extra) {
    const card = document.createElement("div");
    card.className = "book-card local";
    card.innerHTML = `
      <div class="cover" ${coverStyle(it.title)}><span>${escapeHtml(it.title)}</span></div>
      <div class="meta">
        <div class="t">${escapeHtml(it.title)}</div>
        <div class="a">${escapeHtml(it.type.toUpperCase())} · ${Math.max(1, Math.round(it.size / 1e6))} MB</div>
        <div class="loc" title="${escapeHtml(it.rel)}">${icon("folder")} ${escapeHtml(labelOf(it.source))} · not opened yet</div>
      </div>`;
    const openLocal = async () => {
      showToast(`Opening ${it.fileName}…`);
      try {
        await importBytes(it.fileName, await readAll(it), true);
      } catch (err: any) {
        showToast(err?.message || String(err));
      }
    };
    card.addEventListener("click", () => void openLocal());
    makeOpenable(card, `Open ${it.title}, from the folder ${labelOf(it.source)}`, () => void openLocal());
    const firstRemote = bookGrid.querySelector(".elsewhere-head");
    firstRemote ? bookGrid.insertBefore(card, firstRemote) : bookGrid.appendChild(card);
  }
}
// ---- book bundles (src/bundles.ts): one card for a book's copies, versions and volumes, with its audio ----------
type Member = { file: string; own?: BookRecord; shelf?: ReturnType<typeof shelfItems>[number]; local?: ReturnType<typeof localItems>[number] };
function membersOf(b: Bundle, books: BookRecord[]): Member[] {
  const same = (a: string, c: string) => a.toLowerCase() === c.toLowerCase();
  return b.files.map((file) => ({
    file,
    own: books.find((x) => same(x.fileName, file)),
    shelf: shelfItems().find((x) => same(x.fileName, file)),
    local: localItems().find((x) => same(x.fileName, file)),
  }));
}
const whereOf = (m: Member) => (m.own && !m.own.evicted ? "Here" : m.local ? `Folder ${labelOf(m.local.source)}` : m.shelf ? `Google Drive · ${Math.max(1, Math.round(m.shelf.size / 1e6))} MB` : m.own ? "In the cloud library" : "Not found");

function bundleCard(b: Bundle, books: BookRecord[]): HTMLElement {
  const ms = membersOf(b, books);
  const cover = ms.find((m) => m.own?.cover)?.own?.cover;
  const thumb = cover ? undefined : ms.find((m) => m.shelf?.thumb)?.shelf?.thumb; // no copy downloaded yet: Drive's picture
  const card = document.createElement("div");
  card.className = "book-card bundle";
  card.innerHTML = `
    <div class="cover" ${coverStyle(b.title)}>${cover ? `<img src="${cover}" alt="" width="200" height="300" />` : `<span>${escapeHtml(b.title)}</span>`}<span class="bs-count">${ms.length}</span></div>
    <div class="meta">
      <div class="t">${escapeHtml(b.title)}</div>
      <div class="a">${escapeHtml(b.author || "")}</div>
      <div class="loc">${escapeHtml([bundleSummary(b), b.audio ? "Audio" : ""].filter(Boolean).join(" · "))}</div>
    </div>`;
  shelfThumb(card.querySelector<HTMLElement>(".cover")!, thumb);
  const open = () => void openBundleSheet(b.id);
  card.addEventListener("click", open);
  makeOpenable(card, `Open the bundle ${b.title}: ${ms.length} copies${b.audio ? " and audio" : ""}`, open);
  return card;
}

/** The record of a member, imported into the Library first when it is only in Drive or a folder (not opened). */
async function memberRecord(m: Member): Promise<BookRecord | null> {
  if (m.own && !m.own.evicted) return m.own;
  let bytes: ArrayBuffer | null = null;
  if (m.local) bytes = await readAll(m.local);
  else if (m.shelf) bytes = await downloadShelfItem(m.shelf, (d, t) => showToast(`Downloading ${m.file} · ${t ? Math.round((100 * d) / t) : 0}%`));
  if (!bytes) return m.own || null;
  await importBytes(m.file, bytes, false);
  return (await getBook(`${m.file}-${bytes.byteLength}`)) || null;
}
async function openMember(m: Member) {
  showToast(`Opening ${m.file}…`);
  const rec = await memberRecord(m);
  if (!rec) return showToast(`${m.file} is not on this device or in Drive.`);
  ($("#bundle-sheet") as HTMLDialogElement).close();
  await openBook(rec);
}

const AUDIO_EXTS = ["m4b", "mp3", "m4a", "aac", "ogg", "opus", "flac", "wav"];
/** Bring the bundle's Drive audio into its first copy and open it there (the book player plays it). */
async function listenToBundle(b: Bundle, books: BookRecord[]) {
  const ms = membersOf(b, books);
  const home = ms.find((m) => m.own) || ms[0];
  if (!home) return;
  const rec = await memberRecord(home);
  if (!rec) return showToast(`${home.file} is not on this device or in Drive.`);
  if (!(await getAudioTracks(rec.id)).length && b.audio?.folder) {
    const list = (await driveListTree(b.audio.folder, AUDIO_EXTS)) || [];
    if (!list.length) return showToast(`No audio in Drive → ${b.audio.folder}.`);
    list.sort((x, y) => x.rel.localeCompare(y.rel, undefined, { numeric: true }));
    const files: File[] = [];
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      const blob = await driveDownload(t.id, (d, n) => showToast(`Downloading audio ${i + 1} of ${list.length} · ${n ? Math.round((100 * d) / n) : 0}%`));
      files.push(new File([blob], t.name, { type: blob.type || "audio/mp4" }));
    }
    await storeAudio(rec.id, files);
  }
  ($("#bundle-sheet") as HTMLDialogElement).close();
  await openBook(rec);
}

async function openBundleSheet(id: string) {
  const b = bundleById(id);
  const dlg = $("#bundle-sheet") as HTMLDialogElement;
  if (!b) return dlg.open && dlg.close();
  const books = await listBooks();
  const ms = membersOf(b, books);
  const withAudio: string[] = [];
  for (const m of ms) if (m.own && (await getAudioTracks(m.own.id)).length) withAudio.push(m.file);
  dlg.innerHTML = `
    <div class="bs-head"><div><h2 id="bs-title">${escapeHtml(b.title)}</h2><div class="bs-sub">${escapeHtml(b.author || "")}</div></div>
      <button class="icon-btn" data-bs="close" aria-label="Close" title="Close"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg></button></div>
    ${b.audio || withAudio.length ? `<div class="bs-listen"><button class="open-btn" data-bs="listen">${icon("headphones")} Listen</button><span class="bs-sub">${withAudio.length ? "Audio on this device" : `Audio in Google Drive → ${escapeHtml(b.audio!.label || b.audio!.folder.split("/").pop()!)}; downloaded the first time`}</span></div>` : ""}
    <h3 class="bs-h">Copies</h3>
    ${ms.map((m, i) => `<div class="bs-row"><button class="bs-open" data-bs="open" data-i="${i}"><b>${escapeHtml(memberLabel(b, m.file))}</b><span>${escapeHtml(m.file.replace(/\.[^.]+$/, ""))}</span><small>${escapeHtml(whereOf(m))}</small></button>
      <button class="chip" data-bs="remove" data-i="${i}" aria-label="Remove ${escapeHtml(m.file)} from the bundle">Remove</button></div>`).join("")}
    <div class="bs-actions"><button class="open-btn ghost" data-bs="add">Add a book to this bundle…</button><button class="open-btn ghost" data-bs="audio">${icon("headphones")} Add audio…</button></div>`;
  dlg.onclick = async (e) => {
    if (e.target === dlg) return dlg.close(); // a tap outside the sheet
    const t = (e.target as HTMLElement).closest<HTMLElement>("[data-bs]");
    if (!t) return;
    const m = t.dataset.i !== undefined ? ms[+t.dataset.i] : undefined;
    try {
      if (t.dataset.bs === "close") dlg.close();
      else if (t.dataset.bs === "open" && m) await openMember(m);
      else if (t.dataset.bs === "remove" && m) {
        removeFromBundle(m.file);
        showToast(`${m.file} is a separate book again.`);
        void openBundleSheet(b.id);
      } else if (t.dataset.bs === "listen") await listenToBundle(b, books);
      else if (t.dataset.bs === "add") pickBundleMate({ fileName: b.files[0], title: b.title, author: b.author });
      else if (t.dataset.bs === "audio") {
        const home = ms.find((x) => x.own) || ms[0];
        const rec = home ? await memberRecord(home) : null;
        if (!rec) return showToast("Open one copy of this book first.");
        detailsId = rec.id;
        audioImportTarget = "details";
        dlg.close();
        pickAudioFiles();
      }
    } catch (err: any) {
      showToast(err?.message || String(err));
    }
  };
  if (!dlg.open) dlg.showModal();
}

/** Pick another book to bundle with `target`: every book, folder book and Drive book not already in its bundle. */
async function pickBundleMate(target: { fileName: string; title: string; author?: string }) {
  const books = await listBooks();
  const mine = bundleOfFile(target.fileName);
  const seen = new Set<string>();
  const items: { file: string; title: string; where: string }[] = [];
  const add = (file: string, title: string, where: string) => {
    const k = file.toLowerCase();
    if (seen.has(k) || k === target.fileName.toLowerCase() || mine?.files.some((f) => f.toLowerCase() === k)) return;
    seen.add(k);
    items.push({ file, title, where });
  };
  for (const b of books) add(b.fileName, b.title, "Here");
  for (const i of localItems()) add(i.fileName, i.title, `Folder ${labelOf(i.source)}`);
  for (const i of shelfItems()) add(i.fileName, i.title, `Google Drive → ${i.folder}`);
  items.sort((a, b) => a.title.localeCompare(b.title));
  const dlg = $("#bundle-sheet") as HTMLDialogElement;
  dlg.innerHTML = `<div class="bs-head"><div><h2 id="bs-title">Bundle with ${escapeHtml(target.title)}</h2><div class="bs-sub">Pick the other copy, version or volume.</div></div>
    <button class="icon-btn" data-bs="close" aria-label="Close" title="Close"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg></button></div>
    <input class="ds-input bs-filter" placeholder="Filter by title" aria-label="Filter by title" autocomplete="off">
    <div class="bs-list">${items.map((it, i) => `<button class="bs-open" data-pick="${i}"><b>${escapeHtml(it.title)}</b><span>${escapeHtml(it.file)}</span><small>${escapeHtml(it.where)}</small></button>`).join("") || `<p class="bs-sub">No other books yet.</p>`}</div>`;
  dlg.querySelector<HTMLInputElement>(".bs-filter")!.addEventListener("input", (e) => {
    const q = (e.target as HTMLInputElement).value.toLowerCase();
    dlg.querySelectorAll<HTMLElement>("[data-pick]").forEach((el) => (el.hidden = !!q && !el.textContent!.toLowerCase().includes(q)));
  });
  dlg.onclick = (e) => {
    if (e.target === dlg) return dlg.close();
    const t = (e.target as HTMLElement).closest<HTMLElement>("[data-pick],[data-bs]");
    if (!t) return;
    if (t.dataset.bs === "close") return dlg.close();
    const it = items[+t.dataset.pick!];
    if (!it) return;
    const b = bundleWith(target, it.file);
    showToast(`Bundled: ${b.title}.`);
    void openBundleSheet(b.id);
  };
  if (!dlg.open) dlg.showModal();
}
onBundlesChange(() => {
  if (booksShown()) void refreshLibrary();
});
/** Drive libraries (driveShelf.ts): a bar with each Drive folder, and a card for every book there not yet opened. */
let shelfOpening = "";
function renderShelf(localIds: Set<string>) {
  bookGrid.querySelectorAll(".ds-bar, .book-card.shelf, .ds-head").forEach((n) => n.remove());
  if (currentFolder) return;
  const folders = shelfFolders();
  const bar = document.createElement("div");
  bar.className = "lf-bar ds-bar";
  const count = (f: string) => shelfItems().filter((i) => i.folder === f).length;
  bar.innerHTML =
    folders
      .map((f) => `<span class="lf-chip" title="Google Drive → My Drive/${escapeHtml(f.folder)}">${icon("cloud")} ${escapeHtml(f.folder)} <small>${count(f.folder)}</small>${isConfigShelf(f.folder) ? "" : `<button class="lf-x" data-ds-rm="${escapeHtml(f.folder)}" title="Stop showing this Drive folder (the books stay in Drive)" aria-label="Remove library ${escapeHtml(f.folder)}">✕</button>`}</span>`)
      .join("") +
    (folders.length ? `<button class="open-btn ghost lf-btn" data-ds="rescan" title="List the Drive folders again" aria-label="List the Drive folders again">↻</button>` : "") +
    `<form class="ds-add" data-ds-form hidden><input class="ds-input" name="folder" placeholder="Folder in My Drive, e.g. Books/Novels" autocomplete="off" spellcheck="false" aria-label="Drive folder"><button class="open-btn lf-btn" type="submit">Add</button></form>`;
  bar.hidden = !folders.length; // "＋ Add → Show a Google Drive folder…" opens the form
  bar.addEventListener("click", async (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>("[data-ds],[data-ds-rm]");
    if (!t) return;
    try {
      if (t.dataset.dsRm) removeShelf(t.dataset.dsRm);
      else {
        showToast("Listing your Drive libraries…");
        showToast((await rescanShelf(true)) || "Connect Google Drive to list your Drive libraries.");
      }
    } catch (err: any) {
      showToast(err?.message || String(err));
    }
  });
  bar.querySelector<HTMLFormElement>("[data-ds-form]")!.addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = (e.currentTarget as HTMLFormElement).querySelector("input")!;
    showToast("Looking in Drive…");
    try {
      showToast(await addShelf(input.value));
    } catch (err: any) {
      showToast(err?.message || String(err));
    }
  });
  const lfBar = bookGrid.querySelector(".lf-bar:not(.ds-bar)");
  lfBar ? lfBar.after(bar) : bookGrid.prepend(bar);
  void rescanShelf().catch(() => {}); // at most every 10 minutes
  const extra = shelfItems().filter((i) => !localIds.has(i.id) && !localItems().some((l) => l.id === i.id) && !bundleOfFile(i.fileName));
  const st = shelfState();
  const firstRemote = bookGrid.querySelector(".elsewhere-head:not(.ds-head)");
  const place = (n: Element) => (firstRemote ? bookGrid.insertBefore(n, firstRemote) : bookGrid.appendChild(n));
  // the three states of the Drive list (antislop R-27): listing, failed, and listed
  if (folders.length && (st.busy || st.error) && (st.error || !extra.length)) {
    const note = document.createElement("div");
    note.className = "elsewhere-head ds-head";
    note.setAttribute("role", "status");
    note.innerHTML = st.error
      ? `<b>In Google Drive</b> <span>${escapeHtml(st.error)}</span> <button class="open-btn ghost lf-btn" data-ds-retry>Retry</button>`
      : `<b>In Google Drive</b> <span>Listing the books in ${escapeHtml(folders.map((f) => f.folder).join(", "))}…</span>`;
    note.querySelector("[data-ds-retry]")?.addEventListener("click", () => void rescanShelf(true).catch(() => {}));
    place(note);
  }
  if (!extra.length) return;
  const head = document.createElement("div");
  head.className = "elsewhere-head ds-head";
  head.innerHTML = `<b>In Google Drive</b> <span>${extra.length} book${extra.length === 1 ? "" : "s"} not opened on this device yet. Tap one to download it.</span>`;
  place(head);
  for (const it of extra) {
    const card = document.createElement("div");
    card.className = "book-card shelf";
    const sub = it.rel.includes("/") ? `${it.folder}/${it.rel.split("/").slice(0, -1).join("/")}` : it.folder;
    card.innerHTML = `
      <div class="cover" ${coverStyle(it.title)}><span>${escapeHtml(it.title)}</span></div>
      <div class="meta">
        <div class="t">${escapeHtml(it.title)}</div>
        <div class="a">${escapeHtml(it.type.toUpperCase())} · ${Math.max(1, Math.round(it.size / 1e6))} MB</div>
        <div class="loc" title="My Drive/${escapeHtml(it.folder)}/${escapeHtml(it.rel)}">${icon("cloud")} ${escapeHtml(sub)}</div>
      </div>`;
    shelfThumb(card.querySelector<HTMLElement>(".cover")!, it.thumb);
    const openShelf = async () => {
      if (shelfOpening) return showToast(`Still downloading ${shelfOpening}…`);
      shelfOpening = it.title;
      try {
        const bytes = await downloadShelfItem(it, (d, t) => showToast(`Downloading ${it.title} · ${t ? Math.round((100 * d) / t) : 0}%`));
        showToast(`Opening ${it.title}…`);
        await importBytes(it.fileName, bytes, true);
      } catch (err: any) {
        showToast(err?.message || String(err));
      } finally {
        shelfOpening = "";
      }
    };
    card.addEventListener("click", () => void openShelf());
    makeOpenable(card, `Download and open ${it.title}, from Google Drive ${sub}`, () => void openShelf());
    firstRemote ? bookGrid.insertBefore(card, firstRemote) : bookGrid.appendChild(card);
  }
}
onShelfChange(() => {
  if (booksShown()) void refreshLibrary();
});
onLocalChange(() => {
  if (booksShown()) void refreshLibrary();
});
if (localSources().length) setTimeout(() => void rescan().catch(() => {}), 1500); // files may have changed since last time

onInventories(() => {
  if (booksShown()) void refreshLibrary();
});

async function refreshLibrary() {
  const books = await listBooks();
  const folders = await getFolders();
  bookGrid.querySelectorAll(".book-card, .folder-card").forEach((n) => n.remove());

  renderCrumbs();
  updatePasteBtn();
  const subfolders = childFolders(currentFolder, folders, books);
  const here = books.filter((b) => (b.folder || "") === currentFolder && !bundleOfFile(b.fileName)); // bundled books show as their bundle
  // a bundle shows in the folder of its first copy on this device (the Library's top when it has none here)
  const bundleFolder = (bu: Bundle) => membersOf(bu, books).find((m) => m.own)?.own?.folder || "";
  const bundlesHere = bundles().filter((bu) => bundleFolder(bu) === currentFolder);
  const inTree = (f: string, path: string) => f === path || f.startsWith(path + "/");
  emptyHint.style.display = subfolders.length || here.length || bundlesHere.length ? "none" : "block";

  // folder cards first
  for (const path of subfolders) {
    // items as the folder shows them: each bundle once, its copies not again
    const count =
      books.filter((b) => inTree(b.folder || "", path) && !bundleOfFile(b.fileName)).length + bundles().filter((bu) => inTree(bundleFolder(bu), path)).length;
    const card = document.createElement("div");
    card.className = "folder-card";
    card.innerHTML = `
      <div class="folder-cover"><div class="folder-ico"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-2z"/></svg></div></div>
      <div class="meta"><div class="folder-name">${escapeHtml(folderName(path))}</div>
      <div class="folder-count">${count} item${count === 1 ? "" : "s"}</div></div>
      <button class="f-ren" title="Rename" aria-label="Rename folder ${escapeHtml(folderName(path))}"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg></button>
      <button class="f-del" title="Delete folder" aria-label="Delete folder ${escapeHtml(folderName(path))}"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg></button>`;
    const openFolder = () => {
      currentFolder = path;
      refreshLibrary();
    };
    card.addEventListener("click", openFolder);
    makeOpenable(card.querySelector<HTMLElement>(".folder-name")!, `Open folder ${folderName(path)}`, openFolder);
    card.querySelector(".f-ren")!.addEventListener("click", (e) => {
      e.stopPropagation();
      void renameFolder(path);
    });
    card.querySelector(".f-del")!.addEventListener("click", (e) => {
      e.stopPropagation();
      void deleteFolder(path);
    });
    // drop a dragged book onto the folder to move it in
    card.addEventListener("dragover", (e) => {
      e.preventDefault();
      card.classList.add("drag-over");
    });
    card.addEventListener("dragleave", () => card.classList.remove("drag-over"));
    card.addEventListener("drop", (e) => {
      e.preventDefault();
      card.classList.remove("drag-over");
      const id = e.dataTransfer?.getData("text/plain");
      if (id) void moveBookToFolder(id, path);
    });
    bookGrid.appendChild(card);
  }

  // bundles (at the top of Books): one card for a book's copies, versions and volumes
  for (const bu of bundlesHere) bookGrid.appendChild(bundleCard(bu, books));
  // then books in this folder
  for (const b of here) {
    const card = document.createElement("div");
    card.className = "book-card";
    const cloudBadge = b.evicted
      ? `<span class="cloud-badge" title="In the cloud. Tap to download"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M19.35 10.04A7.49 7.49 0 0 0 12 4C9.11 4 6.6 5.64 5.35 8.04A5.99 5.99 0 0 0 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96zM14 13v4h-4v-4H7l5-5 5 5h-3z"/></svg></span>`
      : "";
    card.innerHTML = `
      <div class="cover" ${coverStyle(b.title)}>${
        b.cover
          ? `<img src="${b.cover}" alt="" width="200" height="300" />`
          : `<span>${escapeHtml(b.title)}</span>`
      }${cloudBadge}</div>
      <div class="meta">
        <div class="t">${escapeHtml(b.title)}</div>
        <div class="a">${escapeHtml(b.author)}</div>
        <div class="loc">${locationLine(b)}</div>
        <div class="bar"><span style="width:${Math.round((b.progress ?? 0) * 100)}%"></span></div>
      </div>
      <button class="info" title="Details" aria-label="Details of ${escapeHtml(b.title)}"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M11 7h2v2h-2zm0 4h2v6h-2zm1-9C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8z"/></svg></button>
      <button class="cloud-toggle ${isCloudSynced(b.id) ? "on" : ""}" title="${isCloudSynced(b.id) ? "In the cloud library. Tap to remove it" : "Add to the cloud library"}" aria-label="${isCloudSynced(b.id) ? "Remove from the cloud library" : "Add to the cloud library"}" aria-pressed="${isCloudSynced(b.id)}"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19.35 10.04A7.49 7.49 0 0 0 12 4C9.11 4 6.6 5.64 5.35 8.04A5.99 5.99 0 0 0 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96z"/></svg></button>
      <button class="del" title="Remove" aria-label="Remove ${escapeHtml(b.title)}"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg></button>`;
    card.querySelector(".cover")!.addEventListener("click", () => openBook(b));
    makeOpenable(card.querySelector<HTMLElement>(".cover")!, `Open ${b.title}`, () => void openBook(b));
    card.querySelector(".meta")!.addEventListener("click", () => openBook(b));
    card.querySelector(".info")!.addEventListener("click", (e) => {
      e.stopPropagation();
      openDetails(b);
    });
    card.querySelector(".cloud-toggle")!.addEventListener("click", (e) =>
      toggleBookCloud(e, b),
    );
    card.querySelector(".del")!.addEventListener("click", async (e) => {
      e.stopPropagation();
      // undo instead of a confirm: the record is kept in memory and put back on Undo
      const saved = await getBook(b.id);
      await deleteBook(b.id);
      await refreshLibrary();
      if (saved)
        undoable(`Removed “${b.title}”`, {
          undo: async () => {
            await saveBook(saved);
            await refreshLibrary();
          },
        });
    });
    // drag a book onto a folder to move it
    card.draggable = true;
    card.addEventListener("dragstart", (e) => e.dataTransfer?.setData("text/plain", b.id));
    // right-click (desktop) → move/copy menu
    card.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      openBookCtx(e.clientX, e.clientY, b.id);
    });
    // long-press (touch) → move/copy menu
    let lp: number | undefined;
    let longPressed = false;
    card.addEventListener(
      "touchstart",
      (e) => {
        const t = e.touches[0];
        longPressed = false;
        lp = window.setTimeout(() => {
          longPressed = true;
          openBookCtx(t.clientX, t.clientY, b.id);
        }, 500);
      },
      { passive: true },
    );
    const cancelLp = () => window.clearTimeout(lp);
    card.addEventListener("touchmove", cancelLp, { passive: true });
    card.addEventListener("touchend", (e) => {
      window.clearTimeout(lp);
      if (longPressed) e.preventDefault(); // suppress the tap that would open the book
    });
    bookGrid.appendChild(card);
  }
  renderElsewhere(new Set(books.map((b) => b.id)));
  renderFolders(new Set(books.map((b) => b.id)));
  renderShelf(new Set(books.map((b) => b.id)));
}

// Toggle a single book's cloud-library membership from its library card.
async function toggleBookCloud(e: Event, b: BookRecord) {
  e.stopPropagation();
  const btn = e.currentTarget as HTMLButtonElement;
  if (!activeProvider()?.isConnected()) {
    alert("Connect a cloud account first: Library → ⟳ Sync.");
    return;
  }
  btn.classList.add("busy");
  try {
    if (isCloudSynced(b.id)) {
      await removeBookFromCloud(b.id);
    } else {
      setCloudSynced(b.id, true);
      const r = await syncLibrary();
      if (!r.ok) {
        setCloudSynced(b.id, false);
        alert("Couldn't add to cloud: " + r.message);
      }
    }
  } finally {
    await refreshLibrary();
  }
}

// ---- Move / copy books between folders (drag-drop + long-press cut/copy) ----
let clip: { id: string; mode: "cut" | "copy" } | null = null;

function updatePasteBtn() {
  const btn = $("#lib-paste");
  if (clip) {
    btn.hidden = false;
    btn.innerHTML = `${icon("folder")} ${clip.mode === "cut" ? "Move here" : "Copy here"}`;
  } else {
    btn.hidden = true;
  }
}

async function moveBookToFolder(id: string, folder: string) {
  const rec = await getBook(id);
  if (!rec || (rec.folder || "") === folder) return;
  rec.folder = folder;
  await saveBook(rec);
  markDirty();
  await refreshLibrary();
}

async function pasteIntoCurrent() {
  if (!clip) return;
  const rec = await getBook(clip.id);
  if (rec) {
    if (clip.mode === "cut") {
      rec.folder = currentFolder;
      await saveBook(rec);
    } else {
      // copy = a fresh independent record (own progress) in the current folder
      await saveBook({
        ...rec,
        id: `${rec.id}__copy-${Date.now().toString(36)}`,
        folder: currentFolder,
        cfi: undefined,
        progress: 0,
        bookmarks: [],
        annotations: [],
        evicted: false,
        addedAt: Date.now(),
        lastOpened: Date.now(),
      });
    }
    markDirty();
  }
  clip = null;
  updatePasteBtn();
  await refreshLibrary();
}

// Long-press / right-click menu position.
function openBookCtx(x: number, y: number, id: string) {
  const m = $("#book-ctx");
  m.dataset.bookId = id;
  m.hidden = false;
  m.style.left = Math.min(x, window.innerWidth - 230) + "px";
  m.style.top = Math.min(y, window.innerHeight - 110) + "px";
}

/** "＋ Add" on the Books heading: open a book file, a new folder, a device folder or a Google Drive folder. */
function openDriveForm() {
  if (!shelfDriveOn()) return showToast("Connect Google Drive first (Settings → Sync).");
  const bar = bookGrid.querySelector<HTMLElement>(".ds-bar");
  const f = bar?.querySelector<HTMLFormElement>("[data-ds-form]");
  if (!bar || !f) return;
  bar.hidden = false;
  f.hidden = false;
  f.querySelector("input")!.focus();
}
function closeAddMenu(focusBack = false) {
  const m = $("#add-menu");
  if (m.hidden) return;
  m.hidden = true;
  const btn = document.querySelector<HTMLElement>("[data-books-add]");
  btn?.setAttribute("aria-expanded", "false");
  if (focusBack) btn?.focus();
}
function wireAddMenu() {
  const m = $("#add-menu");
  document.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest?.<HTMLElement>("[data-books-add]");
    if (btn) {
      e.stopPropagation();
      if (!m.hidden) return closeAddMenu();
      m.querySelector<HTMLElement>('[data-add="device"]')!.hidden = !foldersAvailable();
      m.hidden = false;
      const r = btn.getBoundingClientRect();
      m.style.left = Math.max(8, Math.min(r.right - m.offsetWidth, window.innerWidth - m.offsetWidth - 8)) + "px";
      const below = r.bottom + 4;
      m.style.top = (below + m.offsetHeight > window.innerHeight - 8 ? Math.max(8, r.top - m.offsetHeight - 4) : below) + "px";
      btn.setAttribute("aria-expanded", "true");
      m.querySelector<HTMLElement>("button:not([hidden])")?.focus();
      return;
    }
  });
  // a tap outside the open menu only closes it (it must not also open the book or folder under the finger)
  document.addEventListener(
    "click",
    (e) => {
      const t = e.target as HTMLElement;
      if (m.hidden || t.closest?.("#add-menu") || t.closest?.("[data-books-add]")) return;
      e.stopPropagation();
      e.preventDefault();
      closeAddMenu();
    },
    true,
  );
  m.addEventListener("keydown", (e) => {
    const items = [...m.querySelectorAll<HTMLElement>("button:not([hidden])")];
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape") closeAddMenu(true);
    else if (e.key === "ArrowDown") items[(i + 1) % items.length]?.focus();
    else if (e.key === "ArrowUp") items[(i - 1 + items.length) % items.length]?.focus();
    else return;
    e.preventDefault();
  });
  m.addEventListener("click", async (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-add]");
    if (!b) return;
    closeAddMenu();
    try {
      if (b.dataset.add === "file") fileInput.click();
      else if (b.dataset.add === "folder") await newFolder();
      else if (b.dataset.add === "device") showToast(await addFolder());
      else openDriveForm();
    } catch (err: any) {
      showToast(err?.message || String(err));
    }
  });
  window.addEventListener("scroll", () => closeAddMenu(), true);
}

// ---- Reader toolbar ⋮ More (phones): Search, Bookmark, Float ----
function closeTbMore(focusBack = false) {
  const m = $("#tb-more");
  if (m.hidden) return;
  m.hidden = true;
  $("#btn-more").setAttribute("aria-expanded", "false");
  if (focusBack) $("#btn-more").focus();
}
function wireTbMore() {
  const m = $("#tb-more");
  const btn = $("#btn-more");
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!m.hidden) return closeTbMore();
    m.querySelector<HTMLElement>('[data-tb="float"]')!.hidden = !(PLATFORM === "desktop" || PLATFORM === "android");
    m.hidden = false;
    const r = btn.getBoundingClientRect();
    m.style.left = Math.max(8, Math.min(r.right - m.offsetWidth, window.innerWidth - m.offsetWidth - 8)) + "px";
    m.style.top = r.bottom + 4 + "px";
    btn.setAttribute("aria-expanded", "true");
    m.querySelector<HTMLElement>("button:not([hidden])")?.focus();
  });
  // a tap outside the open menu only closes it (it must not also turn the page)
  document.addEventListener(
    "click",
    (e) => {
      const t = e.target as HTMLElement;
      if (m.hidden || t.closest?.("#tb-more") || t.closest?.("#btn-more")) return;
      e.stopPropagation();
      e.preventDefault();
      closeTbMore();
    },
    true,
  );
  m.addEventListener("keydown", (e) => {
    const items = [...m.querySelectorAll<HTMLElement>("button:not([hidden])")];
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape") closeTbMore(true);
    else if (e.key === "ArrowDown") items[(i + 1) % items.length]?.focus();
    else if (e.key === "ArrowUp") items[(i - 1 + items.length) % items.length]?.focus();
    else return;
    e.preventDefault();
  });
  m.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-tb]");
    if (!b) return;
    closeTbMore();
    if (b.dataset.tb === "search") $("#btn-search").click();
    else if (b.dataset.tb === "float") $("#btn-float").click();
    else {
      // the button's own flash is hidden on phones: say it in words
      const cfi = view?.lastLocation?.cfi;
      const had = !!cfi && bookmarks.some((x) => x.cfi === cfi);
      addBookmark();
      showToast(had ? "This page is already bookmarked" : cfi ? "Page bookmarked" : "Open a book first");
    }
  });
  window.addEventListener("scroll", () => closeTbMore(), true);
}

function wireLibraryClipboard() {
  $("#book-ctx").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest("button") as HTMLButtonElement | null;
    const id = $("#book-ctx").dataset.bookId;
    $("#book-ctx").hidden = true;
    if (b && id && b.dataset.act === "bundle") {
      void getBook(id).then((rec) => rec && pickBundleMate({ fileName: rec.fileName, title: rec.title, author: rec.author }));
    } else if (b && id) {
      clip = { id, mode: b.dataset.act as "cut" | "copy" };
      updatePasteBtn();
    }
  });
  document.addEventListener("click", (e) => {
    if (!(e.target as HTMLElement).closest?.("#book-ctx")) $("#book-ctx").hidden = true;
  });
  $("#lib-paste").addEventListener("click", pasteIntoCurrent);
}

function renderCrumbs() {
  const nav = $("#lib-crumbs");
  const parts = currentFolder ? currentFolder.split("/") : [];
  // at the top the header already says "Library": the trail shows only inside a folder
  const crumbs = parts.length ? [`<button class="crumb" data-path="">Library</button>`] : [];
  let acc = "";
  for (const p of parts) {
    acc = acc ? `${acc}/${p}` : p;
    crumbs.push(`<span class="crumb-sep">›</span><button class="crumb" data-path="${escapeHtml(acc)}">${escapeHtml(p)}</button>`);
  }
  nav.innerHTML = crumbs.join("");
  nav.querySelectorAll<HTMLElement>(".crumb").forEach((b) => {
    b.addEventListener("click", () => {
      currentFolder = b.dataset.path || "";
      refreshLibrary();
    });
    // drop a book onto a breadcrumb to move it to that folder (e.g. up a level)
    b.addEventListener("dragover", (e) => {
      e.preventDefault();
      b.classList.add("drag-over");
    });
    b.addEventListener("dragleave", () => b.classList.remove("drag-over"));
    b.addEventListener("drop", (e) => {
      e.preventDefault();
      b.classList.remove("drag-over");
      const id = e.dataTransfer?.getData("text/plain");
      if (id) void moveBookToFolder(id, b.dataset.path || "");
    });
  });
}

async function newFolder() {
  const name = prompt("New folder name")?.trim();
  if (!name) return;
  const path = childPath(currentFolder, name.replace(/\//g, "-"));
  const folders = await getFolders();
  folders.push(path);
  await saveFolders(folders);
  refreshLibrary();
}

// Rename a folder and re-path every book + sub-folder beneath it.
async function renameFolder(path: string) {
  const name = prompt("Rename folder", folderName(path))?.trim();
  if (!name) return;
  const dest = childPath(parentOf(path), name.replace(/\//g, "-"));
  if (dest === path) return;
  const folders = (await getFolders()).map((f) =>
    f === path || f.startsWith(path + "/") ? dest + f.slice(path.length) : f,
  );
  await saveFolders(folders);
  for (const b of await listBooks()) {
    if (b.folder === path || b.folder?.startsWith(path + "/")) {
      b.folder = dest + b.folder.slice(path.length);
      await saveBook(b);
    }
  }
  if (currentFolder === path || currentFolder.startsWith(path + "/"))
    currentFolder = dest + currentFolder.slice(path.length);
  markDirty();
  refreshLibrary();
}

// Delete a folder; its books + sub-folders move up to the parent.
async function deleteFolder(path: string) {
  const parent = parentOf(path);
  const before = await getFolders();
  const moved: { id: string; folder?: string }[] = [];
  const folders = before
    .filter((f) => f !== path && !f.startsWith(path + "/"))
    .map((f) => f); // sub-folders are removed; their books move to parent
  await saveFolders(folders);
  for (const b of await listBooks()) {
    if (b.folder === path || b.folder?.startsWith(path + "/")) {
      moved.push({ id: b.id, folder: b.folder });
      b.folder = parent;
      await saveBook(b);
    }
  }
  if (currentFolder === path || currentFolder.startsWith(path + "/")) currentFolder = parent;
  markDirty();
  refreshLibrary();
  undoable(`Deleted folder “${folderName(path)}”${moved.length ? ` · ${moved.length} book${moved.length === 1 ? "" : "s"} moved up` : ""}`, {
    undo: async () => {
      await saveFolders(before);
      for (const m of moved) {
        const b = await getBook(m.id);
        if (b) await saveBook({ ...b, folder: m.folder });
      }
      markDirty();
      refreshLibrary();
    },
  });
}

// Library toolbar "Sync" button opens the sync sheet (all cloud controls live there).
function openSyncSheet() {
  refreshSyncUI();
  $("#sync-sheet").hidden = false;
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
}

// ---------------------------------------------------------------------------
// Book details page (metadata, chapters, audiobook linking)
// ---------------------------------------------------------------------------

let detailsId: string | null = null;

interface ChapterStat {
  label: string;
  href: string;
  depth: number;
  chars: number;
  pages: number;
  startPage: number;
  endPage: number;
}
interface BookStats {
  totalChars: number;
  totalWords: number;
  totalPages: number;
  chapters: ChapterStat[];
}

// Estimate characters per "page" for the CURRENT layout (viewport, font, margins).
function charsPerPage(): number {
  const w = (viewer.clientWidth || 700) - settings.marginLeft - settings.marginRight;
  const h = (viewer.clientHeight || 900) - settings.marginTop - settings.marginBottom;
  const fontPx = 16 * (settings.fontSize / 100);
  const charsPerLine = Math.max(8, w / (fontPx * 0.5)); // ~0.5em per glyph
  const linesPerPage = Math.max(4, h / (fontPx * settings.lineHeight));
  return Math.max(200, Math.round(charsPerLine * linesPerPage));
}

// Read every section's text to count words/chars and paginate per chapter.
async function computeDetails(book: any, toc: any[]): Promise<BookStats> {
  const sections: any[] = book.sections || [];
  const secChars = new Array(sections.length).fill(0);
  let totalChars = 0;
  let totalWords = 0;
  for (let i = 0; i < sections.length; i++) {
    let text = "";
    try {
      const doc = await sections[i].createDocument?.();
      text = doc?.body?.textContent || "";
    } catch {
      /* ignore */
    }
    const clean = text.replace(/\s+/g, " ").trim();
    secChars[i] = clean.length;
    totalChars += clean.length;
    totalWords += clean ? clean.split(" ").length : 0;
  }

  // cumulative char offset at the start of each section
  const secStart = new Array(sections.length).fill(0);
  let acc = 0;
  for (let i = 0; i < sections.length; i++) {
    secStart[i] = acc;
    acc += secChars[i];
  }
  const total = acc;
  const cpp = charsPerPage();
  const pageOf = (chars: number) => Math.max(1, Math.floor(chars / cpp) + 1);

  // include nested chapters (chapters inside PARTs, etc.)
  const flat = flattenToc(toc);
  const idx = flat.map((c) => {
    try {
      const x = book.resolveHref?.(c.href)?.index;
      return x == null || x < 0 ? -1 : Math.min(x, sections.length - 1);
    } catch {
      return -1;
    }
  });
  for (let i = 0; i < idx.length; i++) if (idx[i] < 0) idx[i] = i > 0 ? idx[i - 1] : 0;

  const chapters: ChapterStat[] = flat.map((c, i) => {
    const startChars = secStart[idx[i]] ?? 0;
    const nextChars = i + 1 < flat.length ? (secStart[idx[i + 1]] ?? total) : total;
    const startPage = pageOf(startChars);
    const endPage = Math.max(startPage, pageOf(Math.max(startChars, nextChars - 1)));
    return {
      label: c.label,
      href: c.href,
      depth: c.depth,
      chars: Math.max(0, nextChars - startChars),
      pages: Math.max(1, endPage - startPage + 1),
      startPage,
      endPage,
    };
  });

  const totalPages = Math.max(1, Math.ceil(total / cpp));
  return { totalChars, totalWords, totalPages, chapters };
}

async function openDetails(rec: BookRecord) {
  detailsId = rec.id;
  openOverlay(detailsEl);
  const body = $("#details-body");
  body.innerHTML = `<p class="hint">Analysing book…</p>`;
  let meta: any = {};
  let stats: BookStats = { totalChars: 0, totalWords: 0, totalPages: 0, chapters: [] };
  try {
    const book: any = await makeBook(
      new File([rec.data], rec.fileName || rec.title || "book"),
    );
    meta = book.metadata || {};
    stats = await computeDetails(book, book.toc || []);
    book.destroy?.();
  } catch (e) {
    console.error(e);
  }
  if (detailsId !== rec.id) return; // user navigated away while analysing

  const folders = await getFolders();
  const tracks = await getAudioTracks(rec.id);
  let map = await getAudioMap(rec.id);
  if (map.length !== tracks.length)
    map = defaultAudioMap(tracks.length, stats.chapters.length);
  renderDetails(rec, meta, stats, tracks, map, folders);
}

function chaptersHtml(
  chapters: ChapterStat[],
  tracks: string[],
  map: number[],
): string {
  if (!chapters.length) return `<p class="hint">No chapter list.</p>`;
  return chapters
    .map((c, i) => {
      const files = tracks.filter((_, t) => map[t] === i);
      const audio = files.length
        ? `<span class="d-ch-sub">${icon("headphones")} ${files.map((f) => escapeHtml(f)).join(", ")}</span>`
        : "";
      return `
      <button class="d-chapter" data-href="${escapeHtml(c.href || "")}" style="padding-left:${4 + c.depth * 16}px">
        <span class="d-ch-title">${escapeHtml((c.label || "").trim() || "–")}</span>
        <span class="d-ch-sub">p. ${c.startPage}–${c.endPage} · ${c.pages} page${
          c.pages > 1 ? "s" : ""
        }</span>
        ${audio}
      </button>`;
    })
    .join("");
}

function renderDetails(
  rec: BookRecord,
  meta: any,
  stats: BookStats,
  tracks: string[],
  map: number[],
  folders: string[],
) {
  const title = formatLangMap(meta.title) || rec.title;
  const author = formatContributor(meta.author) || rec.author;
  const lang = formatLangMap(meta.language) || "–";
  const publisher = formatLangMap(meta.publisher) || "–";
  const ext = (rec.fileName.split(".").pop() || "").toUpperCase();
  const size = (rec.data.byteLength / 1048576).toFixed(1) + " MB";
  const nChapters = stats.chapters.length;
  const num = (n: number) => n.toLocaleString();
  const cur = rec.folder || "";
  const folderOptions = ["", ...folders]
    .map(
      (f) =>
        `<option value="${escapeHtml(f)}" ${f === cur ? "selected" : ""}>${
          f ? escapeHtml(f) : "Library (root)"
        }</option>`,
    )
    .join("");

  const audioStatus = !tracks.length
    ? "No audiobook linked."
    : `${tracks.length} audio file${tracks.length > 1 ? "s" : ""} mapped across ${nChapters} chapters`;

  $("#details-body").innerHTML = `
    <div class="d-head">
      <div class="d-cover" ${coverStyle(title)}>${
        rec.cover ? `<img src="${rec.cover}" alt="" />` : escapeHtml(title)
      }</div>
      <div class="d-headmeta">
        <div class="d-title">${escapeHtml(title)}</div>
        <div class="d-author">${escapeHtml(author)}</div>
        <div class="d-prog">${Math.round((rec.progress ?? 0) * 100)}% read</div>
      </div>
    </div>

    <button id="d-edit" class="open-btn ghost d-edit-btn">${icon("edit")} Edit title / author</button>

    <div class="setting">
      <label for="d-folder">Folder</label>
      <select id="d-folder" class="sync-input">${folderOptions}</select>
    </div>

    <div class="d-rows">
      <div><span>Format</span><b>${ext}</b></div>
      <div><span>Size</span><b>${size}</b></div>
      <div><span>Language</span><b>${escapeHtml(lang)}</b></div>
      <div><span>Publisher</span><b>${escapeHtml(publisher)}</b></div>
      <div><span>Chapters</span><b>${nChapters}</b></div>
      <div><span>Pages</span><b>${num(stats.totalPages)}</b></div>
      <div><span>Words</span><b>${num(stats.totalWords)}</b></div>
      <div><span>Characters</span><b>${num(stats.totalChars)}</b></div>
    </div>
    <p class="d-note">Page counts are estimated for your current font size & margins.</p>

    <h3 class="group mark-head">Audiobook</h3>
    <p class="d-note">${audioStatus}</p>
    ${
      tracks.length
        ? `<div class="d-audio-actions">
             <button id="d-map" class="open-btn ghost">Map audio ↔ chapters</button>
             <button id="d-remove-audio" class="open-btn danger">Remove</button>
           </div>`
        : `<button id="d-add-audio" class="open-btn">+ Link audiobook ${
            PLATFORM === "ios" ? "files" : "folder"
          }</button>`
    }

    <h3 class="group mark-head">Cloud library</h3>
    <p class="d-note">${
      isCloudSynced(rec.id)
        ? "Kept in your cloud library and synced across your devices."
        : "Not in the cloud. Add it to sync this book across your devices."
    }</p>
    <div class="d-audio-actions">
      ${
        isCloudSynced(rec.id)
          ? `<button id="d-cloud-remove" class="open-btn danger">Remove from cloud</button>`
          : `<button id="d-cloud-add" class="open-btn">${icon("cloud")} Add to cloud library</button>`
      }
    </div>

    <h3 class="group mark-head">Chapters</h3>
    <div class="d-chapters">${chaptersHtml(stats.chapters, tracks, map)}</div>
  `;

  const body = $("#details-body");
  body.querySelector("#d-edit")?.addEventListener("click", () =>
    renderEditMeta(rec, title, author),
  );
  body.querySelector("#d-folder")?.addEventListener("change", async (e) => {
    rec.folder = (e.target as HTMLSelectElement).value;
    await saveBook(rec);
    markDirty();
  });
  body.querySelector("#d-add-audio")?.addEventListener("click", () => {
    audioImportTarget = "details";
    pickAudio();
  });
  body.querySelector("#d-map")?.addEventListener("click", () =>
    renderMapper(rec, stats.chapters, tracks, map),
  );
  body.querySelector("#d-remove-audio")?.addEventListener("click", async () => {
    if (!confirm("Remove the linked audiobook?")) return;
    await deleteAudio(rec.id);
    if (rec.id === currentId) {
      audioNames = [];
      stopAudio();
    }
    openDetails(rec);
  });
  body.querySelector("#d-cloud-add")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    if (!activeProvider()?.isConnected()) {
      alert("Connect a cloud account first (Library → ⟳ Sync).");
      return;
    }
    setCloudSynced(rec.id, true);
    btn.disabled = true;
    btn.textContent = "Uploading…";
    const r = await syncLibrary();
    if (!r.ok) setCloudSynced(rec.id, false);
    alert(r.ok ? "Added to your cloud library." : "Couldn't add: " + r.message);
    openDetails(rec);
  });
  body.querySelector("#d-cloud-remove")?.addEventListener("click", async () => {
    if (!confirm("Remove this book from the cloud? Your local copy stays.")) return;
    const r = await removeBookFromCloud(rec.id);
    alert(r.message);
    openDetails(rec);
  });
  body.querySelectorAll<HTMLElement>(".d-chapter").forEach((el) =>
    el.addEventListener("click", async () => {
      const href = el.dataset.href;
      await openBook(rec);
      if (href) window.setTimeout(() => view?.goTo(href).catch(() => {}), 150);
    }),
  );
}

// ---- metadata editor (in-app override + write into the EPUB file) ----
function renderEditMeta(rec: BookRecord, title: string, author: string) {
  const isEpub = (rec.fileName.split(".").pop() || "").toLowerCase() === "epub";
  $("#details-body").innerHTML = `
    <div class="d-edit">
      <label>Title</label>
      <input id="ed-title" class="search-input" value="${escapeHtml(title)}" />
      <label>Author</label>
      <input id="ed-author" class="search-input" value="${escapeHtml(author)}" />
      <p class="d-note">${
        isEpub
          ? "Saved in the app and written into the EPUB file."
          : "Saved in the app (this format can't be rewritten in-file)."
      }</p>
      <div class="d-edit-actions">
        <button id="ed-cancel" class="open-btn ghost">Cancel</button>
        <button id="ed-save" class="open-btn">Save</button>
      </div>
    </div>`;
  $("#ed-cancel").addEventListener("click", () => openDetails(rec));
  $("#ed-save").addEventListener("click", async () => {
    const t = $<HTMLInputElement>("#ed-title").value.trim();
    const a = $<HTMLInputElement>("#ed-author").value.trim();
    await saveMeta(rec, t, a, isEpub);
  });
}

async function saveMeta(rec: BookRecord, title: string, author: string, isEpub: boolean) {
  rec.title = title || rec.title;
  rec.author = author || rec.author;
  if (isEpub) {
    try {
      rec.data = editEpubMetadata(rec.data, title, author);
    } catch (e) {
      console.error(e);
      alert("Couldn't write into the EPUB file. Saved in the app only.");
    }
  }
  await saveBook(rec);
  await refreshLibrary();
  openDetails(rec);
}

// Find the OPF path from META-INF/container.xml (fallback: first .opf).
function opfPath(files: Record<string, Uint8Array>): string | null {
  const container = files["META-INF/container.xml"];
  if (container) {
    try {
      const xml = new DOMParser().parseFromString(strFromU8(container), "application/xml");
      const p = xml.querySelector("rootfile")?.getAttribute("full-path");
      if (p) return p;
    } catch {
      /* ignore */
    }
  }
  return Object.keys(files).find((k) => k.toLowerCase().endsWith(".opf")) || null;
}

// Rewrite dc:title / dc:creator in the EPUB's OPF and repack the zip.
function editEpubMetadata(bytes: ArrayBuffer, title: string, author: string): ArrayBuffer {
  const files = unzipSync(new Uint8Array(bytes));
  const path = opfPath(files);
  if (!path || !files[path]) throw new Error("OPF not found");

  const DC = "http://purl.org/dc/elements/1.1/";
  const doc = new DOMParser().parseFromString(strFromU8(files[path]), "application/xml");
  const metadata = doc.querySelector("metadata");
  const setDC = (tag: string, val: string) => {
    if (!val) return;
    let el = doc.getElementsByTagNameNS(DC, tag)[0] as Element | undefined;
    if (!el) {
      el = doc.createElementNS(DC, "dc:" + tag);
      metadata?.appendChild(el);
    }
    el.textContent = val;
  };
  setDC("title", title);
  setDC("creator", author);
  files[path] = strToU8(new XMLSerializer().serializeToString(doc));

  // repack: mimetype MUST be first and stored (uncompressed)
  const ordered: Record<string, [Uint8Array, { level: 0 | 8 }]> = {} as any;
  if (files["mimetype"]) ordered["mimetype"] = [files["mimetype"], { level: 0 }];
  for (const k of Object.keys(files)) {
    if (k !== "mimetype") (ordered as any)[k] = [files[k], { level: 8 }];
  }
  const out = zipSync(ordered as any);
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
}

// ---- audio ↔ chapter mapper (many files per chapter) ----
function renderMapper(
  rec: BookRecord,
  chapters: ChapterStat[],
  tracks: string[],
  map: number[],
) {
  const opts = (sel: number) =>
    `<option value="-1" ${sel < 0 ? "selected" : ""}>&mdash; Auto &mdash;</option>` +
    chapters
      .map((c, i) => {
        // indent nested chapters with figure spaces so the hierarchy reads in a <select>
        const indent = "  ".repeat(c.depth);
        return `<option value="${i}" ${i === sel ? "selected" : ""}>${indent}${i + 1}. ${escapeHtml(
          (c.label || "").trim() || "–",
        )}</option>`;
      })
      .join("");
  const rows = tracks
    .map(
      (name, t) => `
      <div class="map-row">
        <div class="map-reorder">
          <button class="map-move" data-dir="-1" data-track="${t}" title="Move up" ${t === 0 ? "disabled" : ""}>&#9650;</button>
          <button class="map-move" data-dir="1" data-track="${t}" title="Move down" ${t === tracks.length - 1 ? "disabled" : ""}>&#9660;</button>
        </div>
        <div class="map-file">
          <span class="map-num">${t + 1}</span>
          <span class="map-name" title="${escapeHtml(name)}">${escapeHtml(name)}</span>
        </div>
        <select class="map-sel" data-track="${t}">${opts(map[t] ?? -1)}</select>
      </div>`,
    )
    .join("");

  // checklist of chapters used as targets when auto-filling the "Auto" files
  const checks = chapters
    .map(
      (c, i) => `
      <label class="map-chk" style="padding-left:${4 + c.depth * 14}px">
        <input type="checkbox" class="map-chk-box" data-ch="${i}" checked />
        <span>${i + 1}. ${escapeHtml((c.label || "").trim() || "-")}</span>
      </label>`,
    )
    .join("");

  $("#details-body").innerHTML = `
    <h3 class="group mark-head">Map audio → chapters</h3>
    <p class="d-note">Assign each audio file (top) to a book chapter (bottom). Several files can share one chapter.</p>
    <div class="map-actions">
      <button id="map-autofill" class="open-btn">Auto-fill the unmapped files</button>
      <button id="map-even" class="open-btn ghost">Distribute all evenly</button>
    </div>
    <div class="map-head-row">
      <span class="map-head">🎵 Audio file</span>
      <span class="map-head">${icon("book")} Book chapter</span>
    </div>
    <div class="map-list">${rows}</div>
    <details class="map-targets">
      <summary>Chapters to include when auto-filling</summary>
      <div class="map-chk-actions">
        <button id="map-chk-all" class="open-btn ghost">All</button>
        <button id="map-chk-none" class="open-btn ghost">None</button>
      </div>
      <div class="map-chk-list">${checks}</div>
    </details>
    <div class="d-edit-actions">
      <button id="map-cancel" class="open-btn ghost">Cancel</button>
      <button id="map-save" class="open-btn">Save</button>
    </div>`;

  const selects = () =>
    [...document.querySelectorAll<HTMLSelectElement>("#details-body .map-sel")];
  const currentMap = () => {
    const m = [...map];
    selects().forEach((s) => (m[Number(s.dataset.track)] = Number(s.value)));
    return m;
  };

  // reorder: persist current edits + the swap, then re-render from storage
  document.querySelectorAll<HTMLButtonElement>("#details-body .map-move").forEach((b) =>
    b.addEventListener("click", async () => {
      const t = Number(b.dataset.track);
      const j = t + Number(b.dataset.dir);
      if (j < 0 || j >= tracks.length) return;
      await setAudioMap(rec.id, currentMap());
      await swapAudio(rec.id, t, j);
      const tracks2 = await getAudioTracks(rec.id);
      const map2 = await getAudioMap(rec.id);
      if (rec.id === currentId) {
        audioNames = tracks2;
        audioMap = map2;
      }
      renderMapper(rec, chapters, tracks2, map2);
    }),
  );

  $("#map-chk-all").addEventListener("click", () =>
    document.querySelectorAll<HTMLInputElement>(".map-chk-box").forEach((c) => (c.checked = true)),
  );
  $("#map-chk-none").addEventListener("click", () =>
    document.querySelectorAll<HTMLInputElement>(".map-chk-box").forEach((c) => (c.checked = false)),
  );

  // Auto-fill: spread the files still on "Auto" across the ticked chapters in order.
  $("#map-autofill").addEventListener("click", () => {
    const targets = [...document.querySelectorAll<HTMLInputElement>(".map-chk-box")]
      .filter((c) => c.checked)
      .map((c) => Number(c.dataset.ch));
    if (!targets.length) return;
    const auto = selects().filter((s) => Number(s.value) < 0);
    auto.forEach((s, k) => {
      const idx = Math.min(targets.length - 1, Math.floor((k * targets.length) / auto.length));
      s.value = String(targets[idx]);
    });
  });

  $("#map-even").addEventListener("click", () => {
    const even = defaultAudioMap(tracks.length, chapters.length);
    selects().forEach((s, t) => (s.value = String(even[t])));
  });
  $("#map-cancel").addEventListener("click", () => openDetails(rec));
  $("#map-save").addEventListener("click", async () => {
    const m = currentMap();
    await setAudioMap(rec.id, m);
    if (rec.id === currentId) audioMap = m;
    markDirty();
    openDetails(rec);
  });
}

// Offer the user a choice between importing a folder or picking individual files.
function pickAudio() {
  $("#audio-src-sheet").hidden = false;
}

// Folder import: native SAF picker on Android, webkitdirectory input elsewhere.
function pickAudioFolder() {
  $("#audio-src-sheet").hidden = true;
  if (PLATFORM === "android" && typeof (window as any).ReaderNative?.pickAudioFolder === "function") {
    try {
      (window as any).ReaderNative.pickAudioFolder();
      return;
    } catch {
      /* fall through */
    }
  }
  $("#audio-folder-input").click();
}

// Multiple-file import: works on every platform via the standard file input.
function pickAudioFiles() {
  $("#audio-src-sheet").hidden = true;
  $("#audio-input").click();
}

// ---------------------------------------------------------------------------
// Overlays
// ---------------------------------------------------------------------------

const ALL_OVERLAYS = [libraryEl, settingsEl, tocEl, searchEl, detailsEl, helpEl, codeviewEl];

function openOverlay(el: HTMLElement) {
  showChrome();
  for (const o of ALL_OVERLAYS) o.classList.toggle("open", o === el);
  scrim.classList.add("show");
}
// The Library is a section of the app (src/nav.ts): opening it goes through the tabs.
const showLibraryView = () => {
  openOverlay(libraryEl);
  scrim.classList.remove("show"); // the Library is a section, not a panel over the book: nothing to dim
  void refreshLibrary();
};
const openLibrary = () => openBooks(); // closing a book goes back to Books, inside Library
const openSettings = () => openOverlay(settingsEl);

// In-app user guide. Content adapts to the platform (desktop / Android / iOS / web).
function openHelp() {
  openOverlay(helpEl);
  const isDesktop = PLATFORM === "desktop";
  const isAndroid = PLATFORM === "android";
  const isIOS = PLATFORM === "ios";
  const isWeb = PLATFORM === "web";

  const section = (title: string, icon: string, items: (string | false)[]) => {
    const lis = items.filter(Boolean).map((i) => `<li>${i}</li>`).join("");
    if (!lis) return "";
    return `<section class="help-sec"><h3 class="help-h">${icon} ${title}</h3><ul>${lis}</ul></section>`;
  };

  const notesList = RELEASE_NOTES.map((n) => `<li>${n}</li>`).join("");

  $("#help-body").innerHTML = `
    <p class="help-intro">Reader is a private, offline reader for ebooks, audiobooks, and any text or code file. Nothing you read leaves your device: there are no ads and no tracking. Here's everything it can do.</p>

    <section class="help-sec whatsnew">
      <h3 class="help-h">🆕 Version ${APP_VERSION} <span class="help-build">· ${APP_BUILD_DATE}</span></h3>
      ${RELEASE_NOTES.length ? `<p class="help-latest"><b>Latest:</b> ${RELEASE_NOTES[0]}</p><ul>${notesList}</ul>` : ""}
    </section>

    ${section("Your library", "📚", [
      "<b>Add files</b>: tap <i>+ Open book</i>. When you open a file you can <b>Add it to the library</b> or just <b>View once</b> (without saving). Pick several files at once to import them together.",
      "<b>Folders</b>: tap <i>＋ New folder</i> to organise your library. Open a folder to go in; use the <b>breadcrumb</b> to come back; rename or delete it with the pencil and bin in its corner. New files land in the folder you're viewing.",
      "Move a book between folders from its <b>details</b> page (the <i>Folder</i> dropdown).",
      "Books are sorted <b>most recently opened first</b>. Tap to open; tap <b>ⓘ</b> for the details page.",
      isAndroid && "Open a file from another app (Files, Drive) with <i>Open with → Reader</i>.",
      isDesktop && "Double-click a supported file in Finder to open it (file associations).",
    ])}

    ${section("Formats", "🗂️", [
      "<b>Books</b> open in the reader: <b>EPUB, MOBI, AZW3, FB2, CBZ</b> (comics), <b>PDF</b>.",
      "<b>Text &amp; code</b> open in a built-in viewer: <b>TXT, Markdown, HTML, XML, JSON</b> and source files for ~50 languages (JS/TS, Python, Java, C/C++, Rust, Go, CSS, YAML, SQL…).",
      "In the viewer, <b>Markdown</b> and <b>HTML</b> have a <b>Rendered ↔ Source</b> toggle. Source is a real editor: <b>edit and Save</b> back to the library (or download a one-time file).",
    ])}

    ${section("Reading", icon("book"), [
      "<b>Turn pages</b>: tap the right/left edge, swipe, or use the arrow keys / space bar.",
      "Choose <b>Scroll</b> or <b>Page</b> layout in Settings → Display.",
      "Your position is saved automatically and shown on the cover's progress ring.",
      isAndroid && "<b>Volume buttons</b> can turn pages: toggle in Settings → Reading aids.",
      isDesktop && "<b>Media keys</b> (◀◀ / ▶▶) can turn pages: toggle in Settings → Reading aids.",
      "<b>Immersive mode</b> auto-hides the bars; tap the middle to bring them back, or enable <i>Always show header</i>.",
    ])}

    ${section("Appearance", "🎨", [
      "<b>Themes</b>: 14 light and dark palettes, from white and paper to black; progress bars use the theme's accent colour.",
      "<b>Fonts</b>: bundled reader faces (Literata, Bitter, Lora, Merriweather, Atkinson, OpenDyslexic…) or your system font.",
      "Adjust <b>font size, line spacing, alignment, hyphenation</b> and independent <b>top/bottom/left/right margins</b>.",
    ])}

    ${section("Find your place", "🔍", [
      "<b>Contents</b> lists every chapter, including chapters nested inside parts.",
      "<b>Search</b> the current chapter or the whole book; tap a result to jump.",
      "<b>Go to page</b>: type a page number in the search panel.",
      "<b>Bookmarks</b> and <b>highlights &amp; notes</b>: select text to highlight in a colour, add a note, or copy.",
    ])}

    ${section("Listen: Text to speech", icon("speaker"), [
      "Tap <b>▶ → Text-to-speech</b> to have the book read aloud, with auto-scroll.",
      "Turn on <b>word highlight</b>, <b>sentence highlight</b>, or <b>both</b> (Settings → Read aloud). Tap the <b>gear</b> to fully style each: colour &amp; opacity, underline style/thickness, strike-through, font style and weight, with a live preview.",
      "Pick a <b>voice</b> and a <b>speed</b>. The TTS player is one simple bar: −10s · play · stop · +10s · speed.",
      isAndroid && "Android uses the device's built-in TTS engine, so it works offline.",
    ])}

    ${section("Listen: Audiobooks", icon("headphones"), [
      "Tap <b>▶ → Audiobook</b>. Add one as a <b>folder</b> or as <b>individual files</b> (non-audio files are ignored).",
      "On <b>details → Map audio ↔ chapters</b>: reorder files with ▲▼, pin some to chapters, tick the target chapters and <b>Auto-fill</b> the rest in order. One file can span several chapters; several files can share one.",
      "A <b>queue strip</b> shows the files (current centred); the <b>⋮ more</b> sheet has <b>repeat</b> (off / one / all), <b>prev / stop / next</b>, speed, and <b>“resume each file where I left off”</b>.",
      "<b>Continuous mode</b> (in the queue sheet) plays straight through like a music player, ignoring the chapter map.",
    ])}

    ${section("The player & speed", "⏯️", [
      "Scrub the progress bar; <b>−10s / +10s</b>, play/pause and stop are always there.",
      "Open <b>speed</b> for a slider from <b>0.05× to 10×</b> (1× is centred, exponential) plus presets (0.25× … 3×).",
      "<b>Headphone &amp; lock-screen controls</b> drive both TTS and audiobooks.",
      "<b>Auto-advance</b> (Settings → Reading aids) keeps playback flowing into the next chapter; turn it off to stop at each chapter's end.",
    ])}

    ${section("Sync & backup", icon("cloud"), [
      "Open <b>⟳ Sync</b> in the Library to connect <b>Google Drive</b>. Then <b>Sync now</b> moves your reading progress and the whole library.",
      "<b>Progress</b> (position, bookmarks, audio position) merges by <b>furthest progress</b>: read to page 20 on one device and it wins over page 12 on another. <b>Themes &amp; settings stay per-device.</b>",
      "<b>Choose what to sync</b>: each book's details page has <b>Add to / Remove from cloud library</b>. Synced books are stored as their <b>original files in your folder structure</b>, mirrored inside the Drive <i>Reader</i> folder.",
      "<b>Backup file</b>: Export/Import a portable copy of your progress without the cloud.",
    ])}

    ${section("Book details", "ⓘ", [
      "Format, size, language, publisher; <b>word &amp; character counts</b>; a chapter list with <b>start–end pages</b> per chapter, computed for your current font &amp; layout.",
      "<b>Edit title/author</b> (written back into the EPUB), move to a <b>folder</b>, link/map an audiobook, and add/remove from the cloud.",
    ])}

    ${
      isDesktop
        ? section("Desktop window (macOS)", "🖥️", [
            "<b>Float on top</b>, separate focused/background <b>opacity</b> (Settings → Window), and <b>auto-dim</b> when idle. Stays usable at tiny sizes.",
          ])
        : ""
    }
    ${
      isAndroid
        ? section("Android extras", "🤖", [
            "<b>Float (Picture-in-Picture)</b>, native folder import, volume-button paging, and the native TTS engine.",
          ])
        : ""
    }
    ${
      isIOS
        ? section("iPad / iPhone notes", "", [
            "Add audiobooks as <b>individual files</b> (folder import isn't available in the iOS web view).",
          ])
        : ""
    }
    ${
      isWeb
        ? section("Running in a browser", icon("page"), [
            "Stored locally in your browser; clearing site data removes the library. Use the desktop or Android app for floating window, file associations and native TTS.",
          ])
        : ""
    }

    ${section("Tips & tricks", "💡", [
      "Turn on <b>both word + sentence highlight</b> for easy reading-along.",
      "Use <b>folders</b> + selective cloud sync to keep big audiobooks on just the devices you want them.",
      "Long books feel faster in <b>Page</b> layout; reference reads are easier in <b>Scroll</b>.",
      "Everything here is optional and toggleable: set it once and it's remembered.",
    ])}

    <p class="help-foot">Reader ${APP_VERSION}${isWebApp() ? ` · web ${BUILD_ID}` : ""} · Private by design · no ads · no tracking · works offline.</p>
  `;
}

const openTOC = () => openOverlay(tocEl);
function openSearch() {
  openOverlay(searchEl);
  setupGotoPlaceholder();
  $<HTMLInputElement>("#search-input").focus();
}
function closeOverlays() {
  for (const o of ALL_OVERLAYS) o.classList.remove("open");
  scrim.classList.remove("show");
}

// The topmost open bottom-sheet, if any.
function openSheet(): HTMLElement | null {
  for (const sel of [
    "#speed-sheet",
    "#player-more",
    "#queue-sheet",
    "#audio-src-sheet",
    "#open-mode-sheet",
    "#hl-style-sheet",
    "#sync-sheet",
  ]) {
    const el = document.querySelector<HTMLElement>(sel);
    if (el && !el.hidden) return el;
  }
  return null;
}

// Unified "back": close a sheet → leave an overlay to the library → go up a
// folder → (at the library root) signal the caller it's safe to exit.
// Returns false only when there's nothing left to go back to.
function handleBack(): boolean {
  // an open menu closes first (Back must not leave the screen with the menu still floating over the next one)
  if (!$("#add-menu").hidden) {
    closeAddMenu(true);
    return true;
  }
  if (!$("#tb-more").hidden) {
    closeTbMore(true);
    return true;
  }
  if (!$("#book-ctx").hidden) {
    $("#book-ctx").hidden = true;
    return true;
  }
  if (studyBack()) return true;
  const sheet = openSheet();
  if (sheet) {
    sheet.hidden = true;
    return true;
  }
  const overlays = [settingsEl, detailsEl, helpEl, codeviewEl, searchEl, tocEl];
  if (overlays.some((o) => o.classList.contains("open"))) {
    destroyCode();
    openLibrary();
    return true;
  }
  if (booksShown() && currentFolder) {
    currentFolder = parentOf(currentFolder);
    refreshLibrary();
    return true;
  }
  if (libraryEl.classList.contains("open")) {
    if (currentFolder) {
      currentFolder = parentOf(currentFolder);
      refreshLibrary();
      return true;
    }
    return navBack(); // at the library root: back to Today, or let the app close
  }
  // at a section's top (not reading): back goes to Today, then lets the app close
  if (!isReading()) return navBack();
  // reading a book with no overlay open → back to the library
  openLibrary();
  return true;
}

// ---------------------------------------------------------------------------
// Search & Go to
// ---------------------------------------------------------------------------

let searchScope: "chapter" | "book" = "book";
let searchToken = 0;

function currentIndex(): number {
  try {
    return view?.renderer?.getContents?.()?.[0]?.index ?? 0;
  } catch {
    return 0;
  }
}

async function runSearch(query: string) {
  const results = $("#search-results");
  const count = $("#search-count");
  const token = ++searchToken;
  try {
    view?.clearSearch?.();
  } catch {
    /* ignore */
  }
  query = query.trim();
  if (!view || !query) {
    results.innerHTML = `<p class="hint">Type to search.</p>`;
    count.textContent = "";
    return;
  }
  results.innerHTML = `<p class="hint">Searching…</p>`;
  count.textContent = "";

  const opts: any =
    searchScope === "chapter" ? { query, index: currentIndex() } : { query };
  let n = 0;
  let cleared = false;
  try {
    for await (const r of view.search(opts)) {
      if (token !== searchToken) return; // superseded by a newer search
      if (r === "done") break;
      const items = r.subitems
        ? r.subitems.map((s: any) => ({ ...s, label: r.label }))
        : r.cfi
          ? [r]
          : [];
      for (const it of items) {
        if (!cleared) {
          results.innerHTML = "";
          cleared = true;
        }
        results.appendChild(searchRow(it));
        n++;
        count.textContent = String(n);
        if (n >= 500) {
          // safety cap; avoid runaway lists on common words
          results.appendChild(
            Object.assign(document.createElement("p"), {
              className: "hint",
              textContent: "Showing first 500 matches.",
            }),
          );
          return;
        }
      }
    }
  } catch (e) {
    console.error(e);
  }
  if (token !== searchToken) return;
  if (!n) results.innerHTML = `<p class="hint">No matches.</p>`;
}

function searchRow(item: any): HTMLElement {
  const ex = item.excerpt || {};
  const row = document.createElement("button");
  row.className = "toc-item search-result";
  row.innerHTML =
    `<span class="ex-pre">${escapeHtml(ex.pre || "")}</span>` +
    `<b class="ex-match">${escapeHtml(ex.match || "")}</b>` +
    `<span class="ex-post">${escapeHtml(ex.post || "")}</span>`;
  row.addEventListener("click", () => {
    view?.goTo(item.cfi).catch(() => {});
    closeOverlays();
  });
  return row;
}

// ---- Go to (page number if the book has a page list, else percentage) ----
function flattenPageList(list: any[] | undefined, out: any[] = []): any[] {
  for (const item of list || []) {
    if (item.href) out.push(item);
    if (item.subitems) flattenPageList(item.subitems, out);
  }
  return out;
}

function setupGotoPlaceholder() {
  const pages = flattenPageList(view?.book?.pageList);
  $<HTMLInputElement>("#goto-input").placeholder = pages.length
    ? "Page number"
    : "Position % (0–100)";
}

function goToPosition(value: string) {
  const v = value.trim();
  if (!view || !v) return;
  const pages = flattenPageList(view.book?.pageList);
  if (pages.length) {
    const p = pages.find((x) => String(x.label).trim() === v);
    if (p?.href) {
      view.goTo(p.href).catch(() => {});
      closeOverlays();
      return;
    }
  }
  const num = parseFloat(v);
  if (!isNaN(num)) {
    view.goToFraction(Math.max(0, Math.min(100, num)) / 100);
    closeOverlays();
  }
}

// ---------------------------------------------------------------------------
// Settings wiring
// ---------------------------------------------------------------------------

function applyChrome() {
  document.body.dataset.theme = settings.theme;
}

// Show only the settings groups relevant to the current platform, and hide the
// float (pin) button anywhere it can't work (web / mobile).
function applyPlatformVisibility() {
  document.querySelectorAll<HTMLElement>("[data-platforms]").forEach((el) => {
    const list = (el.dataset.platforms || "").split(/\s+/);
    el.style.display = list.includes(PLATFORM) ? "" : "none";
  });
  // float = always-on-top (desktop) or Picture-in-Picture (Android)
  const float = $("#btn-float");
  float.style.display =
    PLATFORM === "desktop" || PLATFORM === "android" ? "" : "none";
  float.title = PLATFORM === "android" ? "Float (Picture-in-Picture)" : "Float on top";
}

function syncSettingsUI() {
  document
    .querySelectorAll<HTMLElement>("#theme-row .chip")
    .forEach((c) => c.classList.toggle("on", c.dataset.theme === settings.theme));
  document
    .querySelectorAll<HTMLElement>("#flow-row .chip")
    .forEach((c) => c.classList.toggle("on", c.dataset.flow === settings.flow));
  $<HTMLSelectElement>("#font-select").value = settings.font;
  $<HTMLInputElement>("#fontsize").value = String(settings.fontSize);
  $("#fontsize-val").textContent = settings.fontSize + "%";
  $<HTMLInputElement>("#lineheight").value = String(settings.lineHeight);
  $("#lineheight-val").textContent = String(settings.lineHeight);
  document
    .querySelectorAll<HTMLElement>("#align-row .chip")
    .forEach((c) => c.classList.toggle("on", c.dataset.align === settings.textAlign));
  $<HTMLInputElement>("#t-hyphenate").checked = settings.hyphenate;
  const mset = (id: string, val: number) => {
    $<HTMLInputElement>("#" + id).value = String(val);
    $("#" + id + "-val").textContent = val + "px";
  };
  mset("margintop", settings.marginTop);
  mset("marginbottom", settings.marginBottom);
  mset("marginleft", settings.marginLeft);
  mset("marginright", settings.marginRight);

  // reading view ("keep header" only applies when auto-hide is on)
  $<HTMLInputElement>("#t-immersive").checked = settings.immersive;
  const ah = $<HTMLInputElement>("#t-alwaysheader");
  ah.checked = settings.alwaysHeader;
  ah.disabled = !settings.immersive;

  // window
  $<HTMLInputElement>("#t-float").checked = settings.floatOnTop;
  $<HTMLInputElement>("#opacity-active").value = String(
    Math.round(settings.opacityActive * 100),
  );
  $("#opacity-active-val").textContent =
    Math.round(settings.opacityActive * 100) + "%";
  $<HTMLInputElement>("#opacity-inactive").value = String(
    Math.round(settings.opacityInactive * 100),
  );
  $("#opacity-inactive-val").textContent =
    Math.round(settings.opacityInactive * 100) + "%";

  // screen
  $<HTMLInputElement>("#t-keepawake").checked = settings.keepAwake;

  // reading aids
  $<HTMLInputElement>("#t-mediakeys").checked = settings.mediaKeys;
  $<HTMLInputElement>("#t-volume").checked = settings.volumeButtons;
  $<HTMLInputElement>("#t-autoadvance").checked = settings.autoAdvance;

  // tts
  $<HTMLInputElement>("#tts-rate").value = String(settings.ttsRate);
  $("#tts-rate-val").textContent = settings.ttsRate.toFixed(1) + "×";
  $<HTMLInputElement>("#t-hl-word").checked = settings.ttsWordHl;
  $<HTMLInputElement>("#t-hl-sentence").checked = settings.ttsSentenceHl;
  initRangeFills(settingsEl);
  refreshSyncUI();
}

// Reflect cloud-sync state in the settings panel.
function refreshSyncUI() {
  const s = loadSyncSettings();
  $<HTMLInputElement>("#sync-folder").value = s.folder;
  $<HTMLInputElement>("#sync-filename").value = s.filename;
  $<HTMLInputElement>("#sync-auto").checked = s.auto;
  $<HTMLInputElement>("#sync-content").checked = s.content;
  $<HTMLInputElement>("#sync-evict").value = String(s.evictDays || 0);

  document.querySelectorAll<HTMLElement>("#sync-providers .sync-prov").forEach((b) => {
    const prov = allProviders().find((p) => p.id === b.dataset.prov);
    const connected = !!prov?.isConnected();
    b.classList.toggle("connected", connected);
    b.toggleAttribute("data-unconfigured", !prov?.isConfigured());
  });

  const acct = activeProvider();
  const connected = !!acct?.isConnected();
  const accEl = $("#sync-account");
  if (connected) {
    const when = lastSynced();
    accEl.hidden = false;
    accEl.textContent =
      `Signed in: ${acct!.account() || acct!.name}` +
      (when ? ` · last synced ${new Date(when).toLocaleString()}` : "");
  } else {
    accEl.hidden = true;
  }
  $("#sync-signout").hidden = !connected;
  void updateLibInfo();
  renderSyncBusy();
}

// Show how many local books are in the cloud library.
async function updateLibInfo() {
  const books = await listBooks();
  const inCloud = books.filter((b) => isCloudSynced(b.id)).length;
  $("#sync-libinfo").textContent = `${inCloud} of ${books.length} book${
    books.length === 1 ? "" : "s"
  } in the cloud library.`;
  $("#sync-addall").hidden = inCloud >= books.length || books.length === 0;
}

// Hide the Sync button + show the progress bar while a sync is running.
function renderSyncBusy() {
  const running = isSyncing();
  $("#sync-now").hidden = running;
  $("#sync-progress-wrap").hidden = !running;
  if (!running) $("#sync-progress-bar").style.width = "0%";
}

function commit() {
  saveSettings(settings);
  applyChrome();
  syncSettingsUI();
  // settings/theme are intentionally NOT synced — no markDirty here
}

function wireUi() {
  $("#btn-toc").addEventListener("click", openTOC);
  $("#btn-search").addEventListener("click", openSearch);
  $("#btn-bookmark").addEventListener("click", addBookmark);
  $("#btn-library").addEventListener("click", openLibrary);
  $("#lib-back").addEventListener("click", () => closeBooks());
  $("#btn-help").addEventListener("click", openHelp);
  $("#btn-back-help").addEventListener("click", openLibrary);
  $("#btn-sync").addEventListener("click", openSyncSheet);
  $("#btn-new-folder").addEventListener("click", newFolder);

  // --- Search & Go to ---
  $("#btn-close-search").addEventListener("click", closeOverlays);
  let searchTimer: number | undefined;
  const searchInput = $<HTMLInputElement>("#search-input");
  searchInput.addEventListener("input", () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => runSearch(searchInput.value), 300);
  });
  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      window.clearTimeout(searchTimer);
      runSearch(searchInput.value);
    }
  });
  document.querySelectorAll<HTMLElement>("#search-scope .chip").forEach((c) =>
    c.addEventListener("click", () => {
      searchScope = c.dataset.scope as "chapter" | "book";
      document
        .querySelectorAll<HTMLElement>("#search-scope .chip")
        .forEach((x) => x.classList.toggle("on", x === c));
      if (searchInput.value.trim()) runSearch(searchInput.value);
    }),
  );
  const gotoInput = $<HTMLInputElement>("#goto-input");
  $("#goto-go").addEventListener("click", () => goToPosition(gotoInput.value));
  gotoInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") goToPosition(gotoInput.value);
  });
  // default search scope
  document
    .querySelectorAll<HTMLElement>("#search-scope .chip")
    .forEach((c) => c.classList.toggle("on", c.dataset.scope === searchScope));
  $("#btn-settings").addEventListener("click", openSettings);
  $("#btn-close-settings").addEventListener("click", closeOverlays);
  $("#btn-close-toc").addEventListener("click", closeOverlays);
  $("#btn-toc-info").addEventListener("click", async () => {
    if (!currentId) return;
    const rec = await getBook(currentId);
    if (rec) openDetails(rec);
  });
  $("#btn-back-details").addEventListener("click", () => {
    // back to reading if we came from the open book, else to the library
    if (currentId && detailsId === currentId) closeOverlays();
    else openLibrary();
  });
  scrim.addEventListener("click", closeOverlays);

  $("#nav-prev").addEventListener("click", () => view?.goLeft());
  $("#nav-next").addEventListener("click", () => view?.goRight());

  // selection popup: highlight colors / note / copy
  document.querySelectorAll<HTMLElement>("#sel-popup .hl-color").forEach((b) =>
    b.addEventListener("click", () => createHighlight(b.dataset.color || "#ffe08a")),
  );
  $("#sel-note").addEventListener("click", () => {
    const note = prompt("Note:");
    if (note != null) createHighlight("#ffe08a", note);
  });
  $("#sel-copy").addEventListener("click", () => {
    if (selText) navigator.clipboard?.writeText(selText).catch(() => {});
    view?.deselect?.();
    hideSelPopup();
  });

  fileInput.addEventListener("change", async () => {
    const files = [...(fileInput.files || [])];
    fileInput.value = "";
    if (files.length === 1) {
      chooseAndOpen(files[0].name, await files[0].arrayBuffer()); // add to library, or view once
    } else if (files.length > 1) {
      // import all into the library without opening; stay in the library
      for (const f of files) await importFile(f, false);
      await refreshLibrary();
      openLibrary();
    }
  });

  // theme
  document.querySelectorAll<HTMLElement>("#theme-row .chip").forEach((c) =>
    c.addEventListener("click", () => {
      settings.theme = c.dataset.theme as Settings["theme"];
      commit();
      applyReaderStyles();
    }),
  );

  // flow (scroll vs page) — foliate switches live
  document.querySelectorAll<HTMLElement>("#flow-row .chip").forEach((c) =>
    c.addEventListener("click", () => {
      settings.flow = c.dataset.flow as Settings["flow"];
      commit();
      applyFlow();
    }),
  );

  $<HTMLSelectElement>("#font-select").addEventListener("change", (e) => {
    settings.font = (e.target as HTMLSelectElement).value;
    commit();
    ensureFontFace();
  });

  $<HTMLInputElement>("#fontsize").addEventListener("input", (e) => {
    settings.fontSize = Number((e.target as HTMLInputElement).value);
    commit();
    applyReaderStyles();
  });

  $<HTMLInputElement>("#lineheight").addEventListener("input", (e) => {
    settings.lineHeight = Number((e.target as HTMLInputElement).value);
    commit();
    applyReaderStyles();
  });

  // text alignment
  document.querySelectorAll<HTMLElement>("#align-row .chip").forEach((c) =>
    c.addEventListener("click", () => {
      settings.textAlign = c.dataset.align as Settings["textAlign"];
      commit();
      applyReaderStyles();
    }),
  );

  // hyphenation
  $<HTMLInputElement>("#t-hyphenate").addEventListener("change", (e) => {
    settings.hyphenate = (e.target as HTMLInputElement).checked;
    commit();
    applyReaderStyles();
  });

  const wireMargin = (id: string, key: keyof Settings) => {
    $<HTMLInputElement>("#" + id).addEventListener("input", (e) => {
      (settings[key] as number) = Number((e.target as HTMLInputElement).value);
      commit();
      applyMargins();
    });
  };
  wireMargin("margintop", "marginTop");
  wireMargin("marginbottom", "marginBottom");
  wireMargin("marginleft", "marginLeft");
  wireMargin("marginright", "marginRight");

  // reading view (immersive)
  $<HTMLInputElement>("#t-immersive").addEventListener("change", (e) => {
    settings.immersive = (e.target as HTMLInputElement).checked;
    commit();
    applyChromeMode();
  });
  $<HTMLInputElement>("#t-alwaysheader").addEventListener("change", (e) => {
    settings.alwaysHeader = (e.target as HTMLInputElement).checked;
    commit();
    applyChromeMode();
  });

  // --- Float button: always-on-top (desktop) / Picture-in-Picture (Android) ---
  $("#btn-float").addEventListener("click", () => {
    if (PLATFORM === "android") {
      try {
        (window as any).ReaderNative?.setPipEnabled?.(true);
        (window as any).ReaderNative?.enterPip?.();
      } catch {
        /* ignore */
      }
      return;
    }
    settings.floatOnTop = !settings.floatOnTop;
    commit();
    applyFloat();
  });
  $<HTMLInputElement>("#t-float").addEventListener("change", (e) => {
    settings.floatOnTop = (e.target as HTMLInputElement).checked;
    commit();
    applyFloat();
  });

  // --- Window: focus-based opacity ---
  $<HTMLInputElement>("#opacity-active").addEventListener("input", (e) => {
    settings.opacityActive = Number((e.target as HTMLInputElement).value) / 100;
    commit();
    applyOpacity();
  });
  $<HTMLInputElement>("#opacity-inactive").addEventListener("input", (e) => {
    settings.opacityInactive = Number((e.target as HTMLInputElement).value) / 100;
    commit();
    applyOpacity();
  });

  // --- Screen: keep awake ---
  $<HTMLInputElement>("#t-keepawake").addEventListener("change", (e) => {
    settings.keepAwake = (e.target as HTMLInputElement).checked;
    commit();
    applyWake();
  });

  // --- Reading aids ---
  $<HTMLInputElement>("#t-mediakeys").addEventListener("change", (e) => {
    settings.mediaKeys = (e.target as HTMLInputElement).checked;
    commit();
    setMediaKeys(settings.mediaKeys);
  });
  $<HTMLInputElement>("#t-volume").addEventListener("change", (e) => {
    settings.volumeButtons = (e.target as HTMLInputElement).checked;
    commit();
    applyVolumeNative();
  });
  $<HTMLInputElement>("#t-autoadvance").addEventListener("change", (e) => {
    settings.autoAdvance = (e.target as HTMLInputElement).checked;
    commit();
  });

  // --- Play (TTS / Audiobook) ---
  $("#btn-tts").addEventListener("click", onPlayButton);
  $("#menu-tts").addEventListener("click", () => {
    closePlayMenu();
    startTTS();
  });
  $("#menu-audio").addEventListener("click", () => {
    closePlayMenu();
    openAudiobook();
  });
  // close the play menu when clicking elsewhere
  document.addEventListener("pointerdown", (e) => {
    const t = e.target as HTMLElement;
    if (!t.closest?.("#play-menu") && !t.closest?.("#btn-tts")) closePlayMenu();
  });
  wirePlayer();
  $<HTMLSelectElement>("#tts-voice").addEventListener("change", (e) => {
    settings.ttsVoice = (e.target as HTMLSelectElement).value;
    ttsVoiceObj = voices.find((v) => v.voiceURI === settings.ttsVoice) || null;
    commit();
  });
  $<HTMLInputElement>("#tts-rate").addEventListener("input", (e) => {
    settings.ttsRate = Number((e.target as HTMLInputElement).value);
    commit();
  });
  $<HTMLInputElement>("#t-hl-word").addEventListener("change", (e) => {
    settings.ttsWordHl = (e.target as HTMLInputElement).checked;
    commit();
    refreshTtsHighlight();
  });
  $<HTMLInputElement>("#t-hl-sentence").addEventListener("change", (e) => {
    settings.ttsSentenceHl = (e.target as HTMLInputElement).checked;
    commit();
    refreshTtsHighlight();
  });
  $("#cfg-hl-word").addEventListener("click", () => openHlEditor("word"));
  $("#cfg-hl-sentence").addEventListener("click", () => openHlEditor("sentence"));
  wireHlEditor();

  // Android volume keys → page turns (forwarded from native as a DOM event)
  window.addEventListener("reader-volume", (e: Event) => {
    if (!settings.volumeButtons || ttsActive) return;
    const dir = (e as CustomEvent).detail;
    if (dir === "next") view?.next();
    else view?.prev();
  });

  // keyboard nav at the document level (when focus is outside the book iframe)
  document.addEventListener("keyup", onKey);

  // desktop affordance: moving the pointer to the top edge reveals the bars
  document.addEventListener("mousemove", (e) => {
    if (e.clientY < 48) showChrome();
  });

  // clicking the chrome-less reading area (outside the book iframe) also toggles
  viewer.addEventListener("click", (e) => {
    if (e.target === viewer) toggleChrome();
  });

  // save exact position before the page is hidden or refreshed
  window.addEventListener("beforeunload", captureNow);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") captureNow();
    // a screen wake lock is dropped when the page is hidden; re-acquire it
    else {
      acquireWake();
      syncOnFocus(); // pull latest the moment the app comes back
    }
  });
  window.addEventListener("focus", syncOnFocus);

  wireSync();
  wireCodeView();
  initStudy();
  // sections: Today, Library (with Books inside), Review, Settings (src/nav.ts)
  initNav(
    {
      showLibrary: showLibraryView,
      hideLibrary: () => {
        libraryEl.classList.remove("open");
        scrim.classList.remove("show");
      },
      openSection: (t) => openSection(t),
      closeSections,
    },
  ); // opens the last section at once (no Library flash); a file opened with the app switches to reading

  window.addEventListener("reader-open-book", async (e) => {
    const rec = await getBook(String((e as CustomEvent).detail));
    if (rec) await openBook(rec);
  });
  window.addEventListener("reader-ui", (e) => {
    const what = String((e as CustomEvent).detail);
    if (what === "reading-settings") openSettings();
    else if (what === "book-sync") openSyncSheet();
    else if (what === "open-help") openHelp();
  });
  // a study track started → stop the book's audiobook / read-aloud
  window.addEventListener("study-play", () => {
    stopAudio();
    stopTTS();
  });
  wireLibraryClipboard();
  wireAddMenu();
  wireTbMore();

  // Back navigation: Esc on desktop/web, Android hardware back (via native bridge)
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") handleBack();
  });
  window.addEventListener("reader-back", () => {
    if (!handleBack()) (window as any).ReaderNative?.exitApp?.();
  });
}

// ---- Sync & backup settings wiring ----
function wireSync() {
  // offline backup file
  $("#sync-export").addEventListener("click", async () => {
    await exportBackup(loadSyncSettings().filename || "reader-backup");
    setSyncStatus("Backup exported.");
  });
  $<HTMLInputElement>("#sync-import").addEventListener("change", async (e) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    try {
      const r = await importBackup(file);
      setSyncStatus(`Imported ${r.books} book${r.books === 1 ? "" : "s"}. Reloading…`);
      setTimeout(() => location.reload(), 800);
    } catch (err: any) {
      setSyncStatus("Import failed: " + (err?.message || "bad file"));
    }
  });

  // cloud account connect / disconnect
  $("#sync-providers").addEventListener("click", async (e) => {
    const btn = (e.target as HTMLElement).closest?.(".sync-prov") as HTMLElement | null;
    if (!btn) return;
    const id = btn.dataset.prov as "gdrive" | "onedrive";
    const prov = allProviders().find((p) => p.id === id);
    if (!prov || !prov.isConfigured()) {
      setSyncStatus(
        "Cloud sign-in isn't set up yet. Add the OAuth client id for " +
          (id === "gdrive" ? "Google Drive" : "OneDrive") +
          " (see Sync setup docs).",
      );
      return;
    }
    try {
      if (prov.isConnected()) {
        await prov.disconnect();
      } else {
        await prov.connect();
        const s = loadSyncSettings();
        s.provider = id;
        saveSyncSettings(s);
      }
      syncSettingsUI();
    } catch (err: any) {
      setSyncStatus("Sign-in failed: " + (err?.message || ""));
    }
  });

  const folder = $<HTMLInputElement>("#sync-folder");
  const filename = $<HTMLInputElement>("#sync-filename");
  folder.addEventListener("change", () => {
    const s = loadSyncSettings();
    s.folder = folder.value.trim() || "ReaderAppData";
    saveSyncSettings(s);
  });
  filename.addEventListener("change", () => {
    const s = loadSyncSettings();
    s.filename = filename.value.trim() || "reader-sync.json";
    saveSyncSettings(s);
  });
  $<HTMLInputElement>("#sync-auto").addEventListener("change", (e) => {
    const s = loadSyncSettings();
    s.auto = (e.target as HTMLInputElement).checked;
    saveSyncSettings(s);
  });
  $<HTMLInputElement>("#sync-content").addEventListener("change", (e) => {
    const s = loadSyncSettings();
    s.content = (e.target as HTMLInputElement).checked;
    saveSyncSettings(s);
  });
  $<HTMLInputElement>("#sync-evict").addEventListener("change", (e) => {
    const s = loadSyncSettings();
    s.evictDays = Math.max(0, Math.floor(+(e.target as HTMLInputElement).value || 0));
    saveSyncSettings(s);
  });

  // live progress from the sync engine → floating toast + in-sheet file list
  setSyncProgressHandler(({ message, pct, items }) => {
    setSyncStatus(message);
    $("#sync-progress-bar").style.width = pct + "%";
    renderSyncToast(message, pct, items);
    renderSyncItems(items);
  });

  $("#sync-addall").addEventListener("click", async () => {
    for (const b of await listBooks()) setCloudSynced(b.id, true);
    await updateLibInfo();
    if (!isSyncing()) $("#sync-now").click(); // upload them now
  });

  $("#sync-signout").addEventListener("click", async () => {
    await activeProvider()?.disconnect();
    const s = loadSyncSettings();
    s.provider = "";
    saveSyncSettings(s);
    setSyncStatus("Signed out. Your books stay on this device.");
    refreshSyncUI();
  });

  $("#sync-now").addEventListener("click", async () => {
    if (isSyncing()) return;
    $("#sync-now").hidden = true;
    $("#sync-progress-wrap").hidden = false;
    $("#sync-progress-bar").style.width = "0%";
    setSyncStatus("Starting sync…");
    const r = await fullSync();
    await refreshLibrary();
    setSyncStatus(r.message + (r.ok ? " ✓" : ""));
    refreshSyncUI();
  });
  $("#sync-close").addEventListener("click", () => ($("#sync-sheet").hidden = true));
  $("#sync-sheet").addEventListener("click", (e) => {
    if (e.target === $("#sync-sheet")) $("#sync-sheet").hidden = true;
  });
}

function setSyncStatus(msg: string) {
  $("#sync-status").textContent = msg;
}

// Floating indicator: current file + percentage + bar. Auto-hides when done.
let syncToastTimer: number | undefined;
function renderSyncToast(message: string, pct: number, items: SyncItem[]) {
  const toast = $("#sync-toast");
  toast.hidden = false;
  $("#sync-toast-msg").textContent = message;
  $("#sync-toast-pct").textContent = pct + "%";
  $("#sync-toast-bar").style.width = pct + "%";
  window.clearTimeout(syncToastTimer);
  // hide shortly after completion (everything done, or 100%)
  const finished = pct >= 100 || (items.length > 0 && items.every((i) => i.status === "done"));
  if (finished) syncToastTimer = window.setTimeout(() => (toast.hidden = true), 2500);
}

// In-sheet list: ✓ synced · ⟳ currently syncing · ○ queued.
function renderSyncItems(items: SyncItem[]) {
  const list = $("#sync-items");
  if (!items.length) {
    list.innerHTML = "";
    list.hidden = true;
    return;
  }
  list.hidden = false;
  const mark = (s: SyncItem["status"]) =>
    s === "done" ? "✓" : s === "active" ? "⟳" : "○";
  const arrow = (d: SyncItem["dir"]) => (d === "up" ? "↑" : "↓");
  list.innerHTML = items
    .map(
      (it) =>
        `<div class="sync-item ${it.status}"><span class="si-mark">${mark(it.status)}</span>` +
        `<span class="si-name">${escapeHtml(it.name)}</span><span class="si-dir">${arrow(it.dir)}</span></div>`,
    )
    .join("");
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

async function boot() {
  registerGoogleDrive();
  setLibraryChangedHandler(() => void refreshLibrary());
  // free up local files not opened recently (re-download from cloud on open)
  void evictOldBooks(loadSyncSettings().evictDays).then((n) => {
    if (n) void refreshLibrary();
  });
  wireUi();
  applyChrome();
  applyPlatformVisibility();
  syncSettingsUI();

  // Text-to-speech: pick the engine (web on desktop/iOS, native on Android)
  ttsEngine =
    PLATFORM === "android" && nativeTTS()
      ? "native"
      : webTTS
        ? "web"
        : nativeTTS()
          ? "native"
          : "none";
  ttsSupported = ttsEngine !== "none";
  if (!ttsSupported) {
    $("#btn-tts").style.display = "none";
    $("#tts-group").style.display = "none";
  } else {
    if (ttsEngine === "web") {
      loadVoices();
      speechSynthesis.onvoiceschanged = loadVoices;
    } else {
      // native engine: no JS voice list, and word boundaries arrive as events
      const voiceSetting = $("#tts-voice").closest(".setting") as HTMLElement | null;
      if (voiceSetting) voiceSetting.style.display = "none";
      window.addEventListener("tts-boundary", (e) =>
        handleTtsBoundary(parseInt((e as CustomEvent).detail, 10) || 0),
      );
      window.addEventListener("tts-end", () => handleTtsEnd());
    }
    setTtsButton();
  }

  // react to native window focus/blur for the opacity feature
  onFocusChange((focused) => {
    windowFocused = focused;
    applyOpacity();
  });
  // macOS hardware media keys (◀◀/▶▶) → page turns
  onMediaKey((dir) => {
    if (!settings.mediaKeys) return;
    if (dir === "next") view?.next();
    else view?.prev();
  });
  applyDesktopFeatures();

  await refreshLibrary();

  // --- File associations ("Open with Reader") ---
  // react to files opened while the app is already running
  onOpenFile((paths) => paths.forEach((p) => openPath(p)));
  // Android delivers the opened file via a DOM event from native
  window.addEventListener("open-file-android", (e) =>
    openPath((e as CustomEvent).detail),
  );

  // files passed at launch (desktop queue + Android pending)
  const pending = await getPendingFiles();
  const androidPending = (window as any).ReaderNative?.getPendingFile?.();
  if (androidPending) pending.push(androidPending);
  if (pending.length) {
    for (const p of pending) await openPath(p);
    return;
  }

  // otherwise stay on the section initNav opened (the last one, Today by default); Today offers "Continue reading"
  void getLastOpened;
}

boot();
