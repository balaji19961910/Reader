// Downloads the scripts and stylesheets that the vault's HTML pages load from the internet (Tailwind, AOS, Tabler
// icons, Google Fonts, CodeMirror …) into public/page-assets/, so Reader shows those pages offline (src/pageView.ts
// inlines them). Fonts inside the CSS are saved once each (woff2, Latin) and named pa:<file> in the CSS. Writes public/page-assets/manifest.json:
// { "<url>": "<file>" }. Run when pages start to use a new library:
//   node scripts/fetch-page-assets.mjs [vault]
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

setTimeout(() => (console.error("TIMEOUT"), process.exit(2)), 180_000).unref();
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const vault = process.argv[2] || `${process.env.HOME}/vscode-workspace/whatnext`;
const out = join(root, "public", "page-assets");
mkdirSync(out, { recursive: true });
// Google Fonts answers with woff2 only for a modern browser
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";

const files = execFileSync("git", ["-C", vault, "ls-files", "*.html"], { encoding: "utf8" }).trim().split("\n").filter(Boolean);
const scripts = new Set(), styles = new Set();
for (const f of files) {
  const html = readFileSync(join(vault, f), "utf8");
  for (const m of html.matchAll(/<script\b[^>]*\bsrc="(https?:\/\/[^"]+)"/gi)) scripts.add(m[1]);
  for (const m of html.matchAll(/<link\b[^>]*>/gi))
    if (/\brel="?stylesheet/i.test(m[0])) {
      const h = m[0].match(/\bhref="(https?:\/\/[^"]+)"/i);
      if (h) styles.add(h[1].replace(/&amp;/g, "&"));
    }
}

async function get(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 30_000);
  try {
    const r = await fetch(url, { headers: { "User-Agent": UA }, signal: ctl.signal });
    if (!r.ok) throw new Error(`${r.status} ${url}`);
    return Buffer.from(await r.arrayBuffer());
  } finally {
    clearTimeout(t);
  }
}
const name = (url, ext) => createHash("sha1").update(url).digest("hex").slice(0, 16) + ext;
let bytes = 0;
const MIME = { woff2: "font/woff2", woff: "font/woff", ttf: "font/ttf", otf: "font/otf", svg: "image/svg+xml", png: "image/png" };

/**
 * A stylesheet whose fonts and images are saved once as their own files and named "pa:<file>" (src/pageView.ts makes
 * them data: URLs when a page opens). @font-face keeps only its woff2 source; Google Fonts keeps only the Latin subset.
 */
const saved = new Map(); // font or image url → file
async function localCss(css, base) {
  if (/fonts\.googleapis\.com/.test(base)) css = css.replace(/\/\*\s*([\w-]+)\s*\*\/\s*@font-face\s*{[^}]*}/g, (all, subset) => (subset === "latin" ? all : ""));
  css = css.replace(/src\s*:\s*([^;}]+)/g, (all, list) => {
    const parts = list.split(/,(?=\s*url\()/);
    const w2 = parts.find((p) => /format\(\s*["']?woff2/.test(p));
    return w2 ? `src:${w2.trim()}` : all;
  });
  const urls = [...new Set([...css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)].map((m) => m[1]).filter((u) => !u.startsWith("data:")))];
  for (const u of urls) {
    const abs = new URL(u, base).href;
    const ext = ((new URL(abs).pathname.match(/\.([a-z0-9]{2,5})$/i) || [, "woff2"])[1]).toLowerCase(); // Google's "l/font?kit=…" is woff2
    try {
      if (!saved.has(abs)) {
        const b = await get(abs);
        const f = name(abs, "." + ext);
        writeFileSync(join(out, f), b);
        saved.set(abs, f);
        bytes += b.length;
      }
      css = css.split(u).join(`pa:${saved.get(abs)}`);
    } catch (e) {
      console.log("  font/image skipped:", abs, e.message);
    }
  }
  return css;
}

const manifest = {};
for (const url of scripts) {
  try {
    const b = await get(url);
    const f = name(url, ".js");
    writeFileSync(join(out, f), b);
    manifest[url] = f;
    bytes += b.length;
  } catch (e) {
    console.log("FAILED", url, e.message);
  }
}
for (const url of styles) {
  try {
    const css = await localCss((await get(url)).toString("utf8"), url);
    const f = name(url, ".css");
    writeFileSync(join(out, f), css);
    manifest[url] = f;
    bytes += css.length;
  } catch (e) {
    console.log("FAILED", url, e.message);
  }
}
writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 1));
console.log(`${Object.keys(manifest).length} of ${scripts.size + styles.size} assets from ${files.length} pages, ${(bytes / 1e6).toFixed(1)} MB → public/page-assets/`);
