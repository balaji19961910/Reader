// ---------------------------------------------------------------------------
// Mermaid diagrams in notes, drawn offline (mermaid is bundled and loaded only
// when a note has a diagram). A diagram is drawn when it scrolls near the
// screen; tapping it opens a full-screen view with pan and zoom.
// ---------------------------------------------------------------------------

type Mermaid = typeof import("mermaid").default;
let lib: Promise<Mermaid> | null = null;
let queue: Promise<unknown> = Promise.resolve(); // mermaid draws one diagram at a time
let seq = 0;
let usedTheme = "";

const DARK = new Set(["dark", "nord", "solarizeddark", "black", "dusk", "midnight", "ocean"]);
const isDark = () => DARK.has(document.body.dataset.theme || "");

// The diagram is measured and drawn in the note's own font: with "inherit" mermaid measured labels in the app's
// font but the note drew them in its (wider) note font, so text ran past the boxes and was cut off.
function mermaid(fontFamily: string): Promise<Mermaid> {
  if (!lib) lib = import("mermaid").then((m) => m.default);
  return lib.then((m) => {
    const theme = isDark() ? "dark" : "default";
    const key = `${theme}|${fontFamily}`;
    if (key !== usedTheme) {
      m.initialize({ startOnLoad: false, securityLevel: "strict", theme, fontFamily, themeVariables: { fontFamily } });
      usedTheme = key;
    }
    return m;
  });
}

async function draw(box: HTMLElement) {
  if (box.dataset.state) return;
  box.dataset.state = "drawing";
  const src = box.dataset.src || "";
  await (queue = queue.then(async () => {
    try {
      const m = await mermaid(getComputedStyle(box).fontFamily || "sans-serif");
      const { svg } = await m.render(`mmd-${++seq}`, src);
      box.innerHTML = svg;
      box.dataset.state = "done";
    } catch (e: any) {
      box.dataset.state = "error";
      box.innerHTML = `<div class="mmd-error">Diagram could not be drawn: ${escapeHtml(String(e?.message || e).split("\n")[0])}</div><pre></pre>`;
      box.querySelector("pre")!.textContent = src;
      document.querySelectorAll(`#dmmd-${seq}, #mmd-${seq}`).forEach((n) => n.remove()); // mermaid's leftovers
    }
  }));
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

let observer: IntersectionObserver | null = null;

/** Turn every ```mermaid block under root into a diagram box (drawn when near the screen). */
export function prepareMermaid(root: HTMLElement) {
  const blocks = root.querySelectorAll<HTMLElement>("pre > code.language-mermaid");
  if (!blocks.length) return;
  observer ??= new IntersectionObserver(
    (entries) => {
      for (const e of entries)
        if (e.isIntersecting) {
          observer!.unobserve(e.target);
          void draw(e.target as HTMLElement);
        }
    },
    { rootMargin: "600px 0px" },
  );
  for (const code of blocks) {
    const box = document.createElement("div");
    box.className = "mmd";
    box.dataset.src = code.textContent || "";
    box.title = "Tap to open full screen";
    box.innerHTML = `<div class="mmd-wait">Diagram…</div>`;
    code.parentElement!.replaceWith(box);
    observer.observe(box);
  }
}

/** Redraw all drawn diagrams (after the theme changes). */
export function redrawMermaid(root: HTMLElement) {
  for (const box of root.querySelectorAll<HTMLElement>(".mmd")) {
    delete box.dataset.state;
    void draw(box);
  }
}

// ---- full-screen viewer -----------------------------------------------------
export function openDiagram(box: HTMLElement) {
  const svg = box.querySelector("svg");
  if (!svg) return;
  const wrap = document.createElement("div");
  wrap.className = "mmd-viewer";
  wrap.innerHTML = `<div class="mmd-stage"></div>
    <div class="mmd-tools">
      <button data-z="-1" aria-label="Zoom out">−</button>
      <button data-z="0" aria-label="Fit">Fit</button>
      <button data-z="1" aria-label="Zoom in">+</button>
      <button data-z="x" aria-label="Close">✕</button>
    </div>`;
  const stage = wrap.querySelector<HTMLElement>(".mmd-stage")!;
  const copy = svg.cloneNode(true) as SVGSVGElement;
  copy.removeAttribute("style");
  copy.style.maxWidth = "none";
  stage.append(copy);
  document.body.append(wrap);

  let s = 1,
    x = 0,
    y = 0;
  const apply = () => (copy.style.transform = `translate(${x}px, ${y}px) scale(${s})`);
  const fit = () => {
    const vb = copy.viewBox.baseVal;
    const w = vb?.width || copy.getBBox().width;
    const h = vb?.height || copy.getBBox().height;
    copy.setAttribute("width", String(w));
    copy.setAttribute("height", String(h));
    s = Math.min((wrap.clientWidth - 24) / w, (wrap.clientHeight - 80) / h, 4);
    x = (wrap.clientWidth - w * s) / 2;
    y = (wrap.clientHeight - h * s) / 2;
    apply();
  };
  const zoomAt = (f: number, cx: number, cy: number) => {
    const ns = Math.min(Math.max(s * f, 0.1), 12);
    x = cx - ((cx - x) * ns) / s;
    y = cy - ((cy - y) * ns) / s;
    s = ns;
    apply();
  };
  fit();

  const close = () => {
    wrap.remove();
    window.removeEventListener("keydown", onKey);
  };
  const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
  window.addEventListener("keydown", onKey);
  wrap.querySelector(".mmd-tools")!.addEventListener("click", (e) => {
    const z = (e.target as HTMLElement).closest<HTMLElement>("[data-z]")?.dataset.z;
    if (z === "x") close();
    else if (z === "0") fit();
    else if (z) zoomAt(z === "1" ? 1.4 : 1 / 1.4, wrap.clientWidth / 2, wrap.clientHeight / 2);
  });
  wrap.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      zoomAt(Math.exp(-e.deltaY / 300), e.clientX, e.clientY);
    },
    { passive: false },
  );
  // one finger pans, two fingers zoom
  const pts = new Map<number, { x: number; y: number }>();
  let lastDist = 0;
  stage.addEventListener("pointerdown", (e) => {
    stage.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    lastDist = 0;
  });
  stage.addEventListener("pointermove", (e) => {
    const p = pts.get(e.pointerId);
    if (!p) return;
    if (pts.size === 1) {
      x += e.clientX - p.x;
      y += e.clientY - p.y;
      apply();
    }
    p.x = e.clientX;
    p.y = e.clientY;
    if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (lastDist) zoomAt(d / lastDist, (a.x + b.x) / 2, (a.y + b.y) / 2);
      lastDist = d;
    }
  });
  const up = (e: PointerEvent) => {
    pts.delete(e.pointerId);
    lastDist = 0;
  };
  stage.addEventListener("pointerup", up);
  stage.addEventListener("pointercancel", up);
}
