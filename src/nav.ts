// ---------------------------------------------------------------------------
// The app's sections (docs/EDD.md → Navigation): Today, Library, Notes, Listen, Review, and Settings.
//
// One level of navigation, the same for every section: a tab bar at the bottom on phones, a sidebar on wide windows
// (the Mac). Opening something inside a section (a chapter, a note, the full player) slides a detail screen in with
// a back arrow; the tabs stay. Reading a book is the one full-screen mode: the tabs hide until the book is closed.
//
// main.ts owns the book Library and the reader; study.ts owns the other sections. This module only switches between
// them through the hooks they register, so neither has to know about the other.
// ---------------------------------------------------------------------------

export type Tab = "today" | "library" | "notes" | "listen" | "review" | "settings";
const TABS: Tab[] = ["today", "library", "notes", "listen", "review", "settings"];
const KEY = "nav:tab";

interface Hooks {
  showLibrary: () => void; // the book Library (main.ts)
  hideLibrary: () => void;
  openSection: (t: Exclude<Tab, "library">) => void | Promise<void>; // Today, Notes, Listen, Review, Settings (study.ts)
  closeSections: () => void;
}
let hooks: Hooks | null = null;
let cur: Tab = (() => {
  const t = localStorage.getItem(KEY) as Tab | null;
  return t && TABS.includes(t) ? t : "today";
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
export function goTab(t: Tab) {
  cur = t;
  try {
    localStorage.setItem(KEY, t);
  } catch {
    /* private mode */
  }
  setReading(false);
  paint();
  if (!hooks) return;
  if (t === "library") {
    hooks.closeSections();
    hooks.showLibrary();
  } else {
    hooks.hideLibrary();
    void hooks.openSection(t);
  }
}

/** Reading a book: full screen, no tabs. */
export function setReading(on: boolean) {
  document.body.classList.toggle("reading", on);
  // the book reader sits under the sections: while it is covered, its buttons leave the Tab order (antislop R-32)
  for (const id of ["toolbar", "reader", "statusbar"]) document.getElementById(id)?.toggleAttribute("inert", !on);
}
export const isReading = () => document.body.classList.contains("reading");

/** Hardware back at a section's top: go to Today first; from Today, let the app close. */
export function navBack(): boolean {
  if (isReading()) return false;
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
    const key = i < 5 ? String(i + 1) : ",";
    if (matchMedia("(hover: hover)").matches) b.title = `${b.textContent?.trim()} (${mac ? "⌘" : "Ctrl+"}${key})`;
  }
  paint();
  if (!startReading) goTab(cur);
}
