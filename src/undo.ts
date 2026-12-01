// ---------------------------------------------------------------------------
// Undo instead of "Are you sure?" (docs/EDD.md → Undo).
//
// A delete happens at once and a bar at the bottom says what went, with an Undo button, for a few seconds.
//   * Things the app can put back exactly (a book record, a folder list) are deleted now and restored on Undo.
//   * Things that cost a download to get back (audio files) are only hidden now; the file goes when the bar goes.
// A pending delete is finished at once when the next one starts or when the app goes to the background, so
// nothing is left half-done if Android closes the app.
// ---------------------------------------------------------------------------

interface Pending {
  commit: () => void | Promise<void>;
  timer: number;
}
let pending: Pending | null = null;

function bar(): HTMLElement {
  let el = document.getElementById("undo-bar");
  if (!el) {
    el = document.createElement("div");
    el.id = "undo-bar";
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    el.hidden = true;
    el.innerHTML = `<span class="ub-msg"></span><button type="button" class="ub-undo">Undo</button>`;
    document.body.appendChild(el);
  }
  return el;
}

/** Finish the pending delete now (if any). */
export function flushUndo() {
  const p = pending;
  if (!p) return;
  pending = null;
  clearTimeout(p.timer);
  bar().hidden = true;
  void p.commit();
}

/**
 * Show "msg · Undo". `undo` runs if the user taps Undo; `commit` runs when the bar goes (or at once on the next
 * delete / when the app is hidden).
 */
export function undoable(msg: string, act: { undo: () => void | Promise<void>; commit?: () => void | Promise<void> }, ms = 6000) {
  flushUndo();
  const el = bar();
  el.querySelector(".ub-msg")!.textContent = msg;
  const btn = el.querySelector<HTMLButtonElement>(".ub-undo")!;
  const p: Pending = { commit: act.commit || (() => {}), timer: 0 };
  p.timer = window.setTimeout(() => pending === p && flushUndo(), ms);
  pending = p;
  btn.onclick = () => {
    if (pending !== p) return;
    pending = null;
    clearTimeout(p.timer);
    el.hidden = true;
    void act.undo();
  };
  el.hidden = false;
}

document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && flushUndo());
window.addEventListener("pagehide", flushUndo);
