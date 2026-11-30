// Bundled open-source reading fonts (OFL). The woff2 files are imported as URLs
// by Vite, then loaded once and inlined as base64 @font-face into the book
// iframe — inlining avoids cross-origin font loading issues in the webview.
import literataUrl from "./fonts/literata.woff2";
import atkinsonUrl from "./fonts/atkinson.woff2";
import opendyslexicUrl from "./fonts/opendyslexic.woff2";
import bitterUrl from "./fonts/bitter.woff2";
import loraUrl from "./fonts/lora.woff2";
import merriweatherUrl from "./fonts/merriweather.woff2";
import interUrl from "./fonts/inter.woff2";

export interface BundledFont {
  key: string; // selector value, e.g. "bundled:literata"
  label: string; // shown in the dropdown
  family: string; // CSS font-family name we register
  url: string;
}

export const BUNDLED_FONTS: BundledFont[] = [
  { key: "bundled:literata", label: "Literata", family: "ReaderLiterata", url: literataUrl },
  {
    key: "bundled:atkinson",
    label: "Atkinson Hyperlegible",
    family: "ReaderAtkinson",
    url: atkinsonUrl,
  },
  { key: "bundled:bitter", label: "Bitter", family: "ReaderBitter", url: bitterUrl },
  { key: "bundled:lora", label: "Lora", family: "ReaderLora", url: loraUrl },
  {
    key: "bundled:merriweather",
    label: "Merriweather",
    family: "ReaderMerriweather",
    url: merriweatherUrl,
  },
  { key: "bundled:inter", label: "Inter", family: "ReaderInter", url: interUrl },
  {
    key: "bundled:opendyslexic",
    label: "OpenDyslexic",
    family: "ReaderOpenDyslexic",
    url: opendyslexicUrl,
  },
];

// ---- more families (30 Nov 2026), several weights each: regular, italic, bold. OFL, licences in fonts/licenses/ --
const FILES = import.meta.glob("./fonts/*-{400,700}-{normal,italic}.woff2", { eager: true, query: "?url", import: "default" }) as Record<string, string>;
export interface FontFace {
  weight: number;
  style: "normal" | "italic";
  url: string;
}
export interface FontFamily {
  key: string;
  label: string;
  family: string; // CSS name we register
  kind: "serif" | "sans" | "mono";
  faces: FontFace[];
}
const facesOf = (slug: string): FontFace[] =>
  Object.entries(FILES)
    .filter(([p]) => p.startsWith(`./fonts/${slug}-`))
    .map(([p, url]) => {
      const m = p.match(/-(400|700)-(normal|italic)\.woff2$/)!;
      return { weight: Number(m[1]), style: m[2] as "normal" | "italic", url };
    });
const fam = (slug: string, label: string, kind: FontFamily["kind"]): FontFamily => ({ key: `bundled:${slug}`, label, family: `Reader-${slug}`, kind, faces: facesOf(slug) });
export const FONT_FAMILIES: FontFamily[] = [
  fam("ia-writer-quattro", "iA Writer Quattro", "sans"),
  fam("ibm-plex-sans", "IBM Plex Sans", "sans"),
  fam("source-serif-4", "Source Serif 4", "serif"),
  fam("crimson-pro", "Crimson Pro", "serif"),
  fam("eb-garamond", "EB Garamond", "serif"),
  fam("noto-serif", "Noto Serif", "serif"),
  fam("ibm-plex-serif", "IBM Plex Serif", "serif"),
  fam("jetbrains-mono", "JetBrains Mono", "mono"),
  fam("fira-code", "Fira Code", "mono"),
  fam("ibm-plex-mono", "IBM Plex Mono", "mono"),
];
// the new families also appear in the book reader's font list (regular weight inlined there)
for (const f of FONT_FAMILIES)
  if (f.kind !== "mono") {
    const reg = f.faces.find((x) => x.weight === 400 && x.style === "normal");
    if (reg) BUNDLED_FONTS.push({ key: f.key, label: f.label, family: f.family, url: reg.url });
  }

/** @font-face rules for a family in the app's own pages (Study notes): every weight, by URL. */
export function pageFontCSS(key: string): string {
  const f = FONT_FAMILIES.find((x) => x.key === key);
  if (f) return f.faces.map((x) => `@font-face{font-family:'${f.family}';src:url('${x.url}') format('woff2');font-weight:${x.weight};font-style:${x.style};font-display:swap;}`).join("");
  const b = BUNDLED_FONTS.find((x) => x.key === key);
  return b ? `@font-face{font-family:'${b.family}';src:url('${b.url}') format('woff2');font-display:swap;}` : "";
}
export const NOTE_FONTS = [
  { key: "system", label: "System", stack: `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif` },
  ...[...FONT_FAMILIES.filter((f) => f.kind !== "mono"), ...BUNDLED_FONTS.filter((b) => ["bundled:inter", "bundled:literata", "bundled:atkinson", "bundled:lora"].includes(b.key))].map((f) => ({
    key: f.key,
    label: f.label,
    stack: `'${f.family}', ${"kind" in f && f.kind === "serif" ? "Georgia, serif" : "system-ui, sans-serif"}`,
  })),
];
export const CODE_FONTS = [
  { key: "system", label: "System", stack: "ui-monospace, Menlo, Consolas, monospace" },
  ...FONT_FAMILIES.filter((f) => f.kind === "mono").map((f) => ({ key: f.key, label: f.label, stack: `'${f.family}', ui-monospace, Menlo, monospace` })),
];

export function isBundled(key: string): boolean {
  return key.startsWith("bundled:");
}

export function familyFor(key: string): string | null {
  return BUNDLED_FONTS.find((f) => f.key === key)?.family ?? null;
}

const cache = new Map<string, string>();

// Returns an @font-face rule (with the font inlined as base64) for a bundled key.
export async function fontFaceCSS(key: string): Promise<string> {
  const font = BUNDLED_FONTS.find((f) => f.key === key);
  if (!font) return "";
  let dataUri = cache.get(font.key);
  if (!dataUri) {
    const buf = await (await fetch(font.url)).arrayBuffer();
    dataUri = "data:font/woff2;base64," + bytesToBase64(new Uint8Array(buf));
    cache.set(font.key, dataUri);
  }
  return `@font-face{font-family:'${font.family}';src:url('${dataUri}') format('woff2');font-display:swap;}`;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}
