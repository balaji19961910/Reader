// ---------------------------------------------------------------------------
// How notes look in Study: fonts, size, a subtle colour scheme, syntax-highlighted code with a Copy button, and an
// outline of the headings. Settings are per device (localStorage "notes:look").
// highlight.js is loaded only when a note has code, with the languages the vault uses.
// ---------------------------------------------------------------------------

import { CODE_FONTS, NOTE_FONTS, pageFontCSS } from "./fonts";

export interface NoteLook {
  font: string; // NOTE_FONTS key
  code: string; // CODE_FONTS key
  scheme: string; // SCHEMES id
  size: number; // px
}
export const SCHEMES = [
  { id: "auto", label: "Auto" }, // follows the app theme
  { id: "paper", label: "Paper" },
  { id: "sepia", label: "Sepia" },
  { id: "night", label: "Night" },
  { id: "nord", label: "Nord" },
  { id: "solarized", label: "Solarized" },
];
const KEY = "notes:look";
const DEFAULT: NoteLook = { font: "bundled:ia-writer-quattro", code: "bundled:jetbrains-mono", scheme: "auto", size: 16 };

export function noteLook(): NoteLook {
  try {
    return { ...DEFAULT, ...JSON.parse(localStorage.getItem(KEY) || "{}") };
  } catch {
    return { ...DEFAULT };
  }
}
export function setNoteLook(p: Partial<NoteLook>) {
  localStorage.setItem(KEY, JSON.stringify({ ...noteLook(), ...p }));
  applyNoteLook();
}

/** Put the chosen fonts, size and scheme on the Study screens. */
export function applyNoteLook() {
  const l = noteLook();
  const root = document.getElementById("study-root");
  if (!root) return;
  const nf = NOTE_FONTS.find((f) => f.key === l.font) || NOTE_FONTS[0];
  const cf = CODE_FONTS.find((f) => f.key === l.code) || CODE_FONTS[0];
  root.style.setProperty("--note-font", nf.stack);
  root.style.setProperty("--code-font", cf.stack);
  root.style.setProperty("--note-size", `${l.size}px`);
  root.dataset.notescheme = l.scheme;
  let st = document.getElementById("note-fonts") as HTMLStyleElement | null;
  if (!st) {
    st = document.createElement("style");
    st.id = "note-fonts";
    document.head.appendChild(st);
  }
  st.textContent = (l.font !== "system" ? pageFontCSS(l.font) : "") + (l.code !== "system" ? pageFontCSS(l.code) : "");
}

// ---- code: highlighting + Copy --------------------------------------------------------------------------------
let hljsP: Promise<any> | null = null;
function hljs(): Promise<any> {
  if (!hljsP)
    hljsP = (async () => {
      const { default: h } = await import("highlight.js/lib/core");
      const langs: Record<string, () => Promise<any>> = {
        java: () => import("highlight.js/lib/languages/java"),
        python: () => import("highlight.js/lib/languages/python"),
        javascript: () => import("highlight.js/lib/languages/javascript"),
        typescript: () => import("highlight.js/lib/languages/typescript"),
        rust: () => import("highlight.js/lib/languages/rust"),
        bash: () => import("highlight.js/lib/languages/bash"),
        shell: () => import("highlight.js/lib/languages/shell"),
        sql: () => import("highlight.js/lib/languages/sql"),
        json: () => import("highlight.js/lib/languages/json"),
        yaml: () => import("highlight.js/lib/languages/yaml"),
        xml: () => import("highlight.js/lib/languages/xml"),
        css: () => import("highlight.js/lib/languages/css"),
        go: () => import("highlight.js/lib/languages/go"),
        kotlin: () => import("highlight.js/lib/languages/kotlin"),
        c: () => import("highlight.js/lib/languages/c"),
        cpp: () => import("highlight.js/lib/languages/cpp"),
        markdown: () => import("highlight.js/lib/languages/markdown"),
        diff: () => import("highlight.js/lib/languages/diff"),
      };
      await Promise.all(Object.entries(langs).map(async ([n, f]) => h.registerLanguage(n, (await f()).default)));
      h.registerAliases(["py"], { languageName: "python" });
      h.registerAliases(["js", "mjs"], { languageName: "javascript" });
      h.registerAliases(["ts"], { languageName: "typescript" });
      h.registerAliases(["rs"], { languageName: "rust" });
      h.registerAliases(["sh", "zsh", "console"], { languageName: "bash" });
      h.registerAliases(["html", "svg"], { languageName: "xml" });
      h.registerAliases(["yml"], { languageName: "yaml" });
      h.registerAliases(["kt"], { languageName: "kotlin" });
      return h;
    })();
  return hljsP;
}
const SKIP = /language-(mermaid|dataview|dataviewjs|text|txt|plain|plaintext)\b/;

/** Highlight the code blocks in a rendered note and give each a Copy button and a language tag. */
export async function decorateCode(root: HTMLElement) {
  const blocks = [...root.querySelectorAll<HTMLElement>("pre > code")].filter((c) => !c.closest(".mmd") && !SKIP.test(c.className));
  for (const code of blocks) {
    const pre = code.parentElement!;
    if (pre.dataset.decorated) continue;
    pre.dataset.decorated = "1";
    pre.classList.add("nl-code");
    const lang = (code.className.match(/language-([\w+-]+)/) || [])[1] || "";
    const bar = document.createElement("div");
    bar.className = "nl-code-bar";
    bar.innerHTML = `<span>${lang}</span><button type="button" class="nl-copy" aria-label="Copy code">Copy</button>`;
    bar.querySelector("button")!.addEventListener("click", async (e) => {
      e.stopPropagation();
      const b = e.currentTarget as HTMLButtonElement;
      try {
        await navigator.clipboard.writeText(code.textContent || "");
        b.textContent = "Copied";
      } catch {
        b.textContent = "Select and copy";
      }
      setTimeout(() => (b.textContent = "Copy"), 1500);
    });
    pre.prepend(bar);
  }
  if (!blocks.length) return;
  const h = await hljs();
  for (const code of blocks) {
    if (code.dataset.highlighted) continue;
    const lang = (code.className.match(/language-([\w+-]+)/) || [])[1];
    if (lang && !h.getLanguage(lang)) continue; // unknown language: leave as plain text
    try {
      h.highlightElement(code);
    } catch {
      /* leave plain */
    }
  }
}

// ---- outline ---------------------------------------------------------------------------------------------------
/** The headings of a note, for the Outline list. */
export function outlineOf(root: HTMLElement): { el: HTMLElement; level: number; text: string }[] {
  return [...root.querySelectorAll<HTMLElement>("h1, h2, h3, h4")]
    .filter((h) => !h.closest(".callout, .mmd, .dv, .fc, .sk-hide"))
    .map((el) => ({ el, level: Number(el.tagName[1]), text: (el.textContent || "").trim() }))
    .filter((x) => x.text);
}
