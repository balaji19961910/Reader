// Tests for src/pageView.ts with the vault's real pages and the bundled public/page-assets/.
// Run: node scripts/test-page-view.mts [vault]
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { linkTarget, preparePage, type PageAssets } from "../src/pageView.ts";

setTimeout(() => (console.error("TIMEOUT"), process.exit(2)), 60_000).unref();
const vault = process.argv[2] || `${process.env.HOME}/vscode-workspace/whatnext`;
const dir = new URL("../public/page-assets/", import.meta.url).pathname;
const manifest: Record<string, string> = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
let fails = 0;
const ok = (c: boolean, m: string) => void (!c && (fails++, console.log("FAIL", m)));

const assets: PageAssets = {
  text: async (u) => (manifest[u] ? readFileSync(join(dir, manifest[u]), "utf8") : null),
  data: async (f) => (existsSync(join(dir, f)) ? `data:font/woff2;base64,${readFileSync(join(dir, f)).toString("base64")}` : null),
};

// links
const pg = "UPSC/Polity/Salient Features.html";
const lt = (h: string) => JSON.stringify(linkTarget(h, pg));
ok(lt("obsidian://search?query=pol4-03") === JSON.stringify({ kind: "id", q: "pol4-03" }), "obsidian search → id");
ok(lt("https://example.org/a") === JSON.stringify({ kind: "web", url: "https://example.org/a" }), "web link");
ok(lt("Other Page.html") === JSON.stringify({ kind: "page", path: "UPSC/Polity/Other Page.html" }), "page beside it");
ok(lt("../Geography/Ch%201.md#Rivers") === JSON.stringify({ kind: "note", path: "UPSC/Geography/Ch 1.md", heading: "Rivers" }), "note up a folder, with heading");
ok(lt("obsidian://open?vault=whatnext&file=UPSC%2FPolity%2FX") === JSON.stringify({ kind: "note", path: "UPSC/Polity/X.md" }), "obsidian open → note");
ok(JSON.parse(lt("tel:123")).kind === "none", "other schemes do nothing");

// every vault page: every internet script and stylesheet that has a local copy ends up inline
const files = execFileSync("git", ["-C", vault, "ls-files", "*.html"], { encoding: "utf8" }).trim().split("\n");
let pages = 0, inlined = 0, left = 0;
for (const f of files) {
  const html = readFileSync(join(vault, f), "utf8");
  const out = await preparePage(html, { saved: "1" }, assets);
  pages++;
  ok(out.includes('Object.defineProperty(window,"localStorage"'), `shim in ${f}`);
  ok(out.indexOf("defineProperty(window,\"localStorage\"") < Math.max(0, out.search(/<script(?![^>]*>\(function\(\)\{\nvar data)/i)) || !/<script/i.test(html), `shim runs before the page's scripts: ${f}`);
  ok(out.includes('{"saved":"1"}'), `store passed in ${f}`);
  for (const m of out.matchAll(/<script\b[^>]*\bsrc="(https?:\/\/[^"]+)"/gi)) (manifest[m[1]] ? (fails++, console.log("FAIL not inlined", m[1], f)) : (left++, console.log("online:", m[1].slice(0, 90), f)));
  for (const m of out.matchAll(/<link\b[^>]*rel="?stylesheet[^>]*href="(https?:\/\/[^"]+)"/gi)) (manifest[m[1].replace(/&amp;/g, "&")] ? (fails++, console.log("FAIL css not inlined", m[1], f)) : (left++, console.log("online:", m[1].slice(0, 90), f)));
  inlined += (html.match(/<script\b[^>]*\bsrc="https?:/gi) || []).length;
  ok(!/pa:[\w.-]+\.(woff2|woff|ttf)/.test(out), `fonts filled in ${f}`);
}
const tw = files.find((f) => readFileSync(join(vault, f), "utf8").includes("cdn.tailwindcss.com"))!;
const twOut = await preparePage(readFileSync(join(vault, tw), "utf8"), {}, assets);
ok(!twOut.includes('src="https://cdn.tailwindcss.com"') && twOut.length > 300_000, `Tailwind inline in ${tw} (${twOut.length} chars)`);

console.log(`${pages} pages prepared, ${inlined} internet scripts seen, ${left} left to load online, ${fails} failures`);
process.exit(fails ? 1 : 0);
