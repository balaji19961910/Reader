// ---------------------------------------------------------------------------
// The app's sections (docs/EDD.md → Navigation): Today, Library, Review, and Settings.
// Library holds everything you study (DESIGN.md): the vault's folders (UPSC, FAANG …) with their chapter bundles
// (note, audio, book pages, interactive pages, tests), and Books. Notes and Listen were folded into it (2 Dec 2026).
//
// One level of navigation, the same for every section: a tab bar at the bottom on phones, a sidebar on wide windows
// (the Mac). Opening something inside a section (a chapter, a note, the full player) slides a detail screen in with
// a back arrow; the tabs stay. Reading a book is the one full-screen mode: the tabs hide until the book is closed.
//
// main.ts owns the book Library and the reader; study.ts owns the other sections. This module only switches between
// them through the hooks they register, so neither has to know about the other.
// ---------------------------------------------------------------------------

export type Tab = "today" | "library" | "review" | "settings";
const TABS: Tab[] = ["today", "library", "review", "settings"];
const OLD: Record<string, Tab> = { notes: "library", listen: "library" }; // tabs that were folded into Library
const KEY = "nav:tab";

interface Hooks {
  showLibrary: () => void; // Books: the book library (main.ts), a screen inside Library
  hideLibrary: () => void;
  openSection: (t: Tab) => void | Promise<void>; // Today, Library, Review, Settings (study.ts)
  closeSections: () => void;
}
let hooks: Hooks | null = null;
let cur: Tab = (() => {
  const raw = localStorage.getItem(KEY) || "";
  const t = (OLD[raw] || raw) as Tab;
  return TABS.includes(t) ? t : "today";
})();

export const currentTab = () => cur;

function paint() {
  document.body.dataset.tab = cur;
  for (const b of document.querySelectorAll<HTMLElement>("#app-tabs [data-navtab]")) {
    const on = b.dataset.navtab === cur;
    b.classList.toggle("on", on);
    if (on) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
}

/** Show a section. Reading mode ends (the book stays where it was). */
export function goTab(t: Tab | "notes" | "listen") {
  t = OLD[t] || (t as Tab);
  cur = t;
  delete document.body.dataset.books;
  try {
    localStorage.setItem(KEY, t);
  } catch {
    /* private mode */
  }
  setReading(false);
  paint();
  if (!hooks) return;
  hooks.hideLibrary();
  void hooks.openSection(t);
}

/** Books are on the Library's main screen (study.ts → renderNotesTree): go there. */
export function openBooks() {
  window.dispatchEvent(new CustomEvent("reader-books-focus")); // study.ts: Library's top, scrolled to Books
  goTab("library");
}
export const booksOpen = () => document.body.dataset.books === "1";
export function closeBooks() {
  goTab("library");
}

/** Reading a book: full screen, no tabs. */
export function setReading(on: boolean) {
  // the sections sit above the reader: a book opened from Today, Library's Books or a search must not open under them
  if (on) hooks?.closeSections();
  document.body.classList.toggle("reading", on);
  // the book reader sits under the sections: while it is covered, its buttons leave the Tab order (antislop R-32)
  for (const id of ["toolbar", "reader", "statusbar"]) document.getElementById(id)?.toggleAttribute("inert", !on);
}
export const isReading = () => document.body.classList.contains("reading");

/** Hardware back at a section's top: go to Today first; from Today, let the app close. */
export function navBack(): boolean {
  if (isReading()) return false;
  if (booksOpen()) {
    closeBooks();
    return true;
  }
  if (cur !== "today") {
    goTab("today");
    return true;
  }
  return false;
}

export function initNav(h: Hooks, startReading = false) {
  hooks = h;
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  for (const b of document.querySelectorAll<HTMLElement>("#app-tabs [data-navtab]")) {
    b.addEventListener("click", () => goTab(b.dataset.navtab as Tab));
    // the keyboard shortcut in the tooltip (study.ts → onShortcut)
    const i = TABS.indexOf(b.dataset.navtab as Tab);
    const key = i < 3 ? String(i + 1) : ",";
    if (matchMedia("(hover: hover)").matches) b.title = `${b.textContent?.trim()} (${mac ? "⌘" : "Ctrl+"}${key})`;
  }
  paint();
  if (!startReading) goTab(cur);
}
