// ---------------------------------------------------------------------------
// Interactive HTML pages from the vault, made to work inside Reader's page view (a sandboxed iframe: scripts run,
// but the page has no origin of its own). preparePage() turns a page into what the iframe shows:
//
//   * Offline: scripts and stylesheets the page loads from the internet (Tailwind, AOS, Tabler icons, Google Fonts,
//     CodeMirror …) are put inline from public/page-assets/ (scripts/fetch-page-assets.mjs); their fonts become
//     data: URLs. A library that is not there yet still loads from the internet.
//   * Storage: the sandbox blocks localStorage, so the page gets its own one, kept by Reader per page
//     (study.ts saves what the page posts back). sessionStorage lasts while the page is open. history.pushState and
//     replaceState, which the sandbox refuses, do nothing instead of failing.
//   * Links: obsidian://search?query=pol4-03 opens that ID in Reader; links to other notes or pages open them in
//     Reader; web links open in the browser. Links inside the page (#…) stay in the page.
// Pure apart from the loaders it is given; tested in scripts/test-page-view.mts.
// ---------------------------------------------------------------------------

export interface PageAssets {
  /** The local copy of a script or stylesheet URL, or null when there is none. */
  text: (url: string) => Promise<string | null>;
  /** A saved font or image ("pa:<file>" in a stylesheet) as a data: URL. */
  data: (file: string) => Promise<string | null>;
}
/** What the page posts to Reader. */
export type PageMsg = { rp: "store"; local: Record<string, string> } | { rp: "link"; href: string } | { rp: "error"; msg: string; src: string };

const unescapeAttr = (s: string) => s.replace(/&amp;/g, "&");

/** The script that runs first in every page: its own storage, and links handed to Reader. */
export function shim(store: Record<string, string>): string {
  const init = JSON.stringify(store).replace(/</g, "\\u003c");
  return `<script>(function(){
var data={local:${init},session:{}};
function make(name){var o=data[name];var t=0;function save(){if(name!=="local")return;clearTimeout(t);t=setTimeout(function(){try{parent.postMessage({rp:"store",local:o},"*")}catch(e){}},250)}
var api={getItem:function(k){k=String(k);return Object.prototype.hasOwnProperty.call(o,k)?o[k]:null},setItem:function(k,v){o[String(k)]=String(v);save()},removeItem:function(k){delete o[String(k)];save()},clear:function(){for(var k in o)delete o[k];save()},key:function(i){var ks=Object.keys(o);return i<ks.length?ks[i]:null}};
Object.defineProperty(api,"length",{get:function(){return Object.keys(o).length}});return api}
try{Object.defineProperty(window,"localStorage",{value:make("local"),configurable:true})}catch(e){}
try{Object.defineProperty(window,"sessionStorage",{value:make("session"),configurable:true})}catch(e){}
["pushState","replaceState"].forEach(function(m){var f=history[m];history[m]=function(){try{return f.apply(history,arguments)}catch(e){}}});
window.addEventListener("error",function(e){try{parent.postMessage({rp:"error",msg:String(e.message||e.type),src:String(e.filename||(e.target&&(e.target.src||e.target.href))||"")},"*")}catch(x){}},true);
document.addEventListener("click",function(e){var a=e.target&&e.target.closest?e.target.closest("a[href]"):null;if(!a||e.defaultPrevented)return;var h=a.getAttribute("href")||"";if(!h||h.charAt(0)==="#"||/^javascript:/i.test(h))return;e.preventDefault();try{parent.postMessage({rp:"link",href:h},"*")}catch(x){}},true);
})();</script>`;
}

/** The page with its libraries inline and the shim first. */
export async function preparePage(html: string, store: Record<string, string>, assets: PageAssets): Promise<string> {
  const fill = async (re: RegExp, s: string, f: (m: RegExpMatchArray) => Promise<string | null>) => {
    const ms = [...s.matchAll(re)];
    const parts = await Promise.all(ms.map(f));
    let out = "", at = 0;
    ms.forEach((m, i) => {
      out += s.slice(at, m.index) + (parts[i] ?? m[0]);
      at = m.index! + m[0].length;
    });
    return out + s.slice(at);
  };
  // <script src="https://…"></script> → the script inline
  html = await fill(/<script\b([^>]*?)\bsrc="(https?:\/\/[^"]+)"([^>]*)>\s*<\/script>/gi, html, async (m) => {
    const t = await assets.text(unescapeAttr(m[2]));
    return t == null ? null : `<script${m[1]}${m[3]}>${t.replace(/<\/(script)/gi, "<\\/$1")}</script>`;
  });
  // <link rel="stylesheet" href="https://…"> → <style>, its saved fonts as data: URLs
  html = await fill(/<link\b[^>]*>/gi, html, async (m) => {
    if (!/\brel=["']?stylesheet/i.test(m[0])) return null;
    const h = m[0].match(/\bhref="(https?:\/\/[^"]+)"/i);
    if (!h) return null;
    let css = await assets.text(unescapeAttr(h[1]));
    if (css == null) return null;
    const files = [...new Set([...css.matchAll(/pa:([\w.-]+)/g)].map((x) => x[1]))];
    for (const f of files) {
      const d = await assets.data(f);
      if (d) css = css.split(`pa:${f}`).join(d);
    }
    return `<style>${css.replace(/<\/(style)/gi, "<\\/$1")}</style>`;
  });
  const s = shim(store);
  const head = html.match(/<head\b[^>]*>/i);
  if (head) return html.replace(head[0], head[0] + s);
  return s + html;
}

/** Where a link from the page at `pagePath` goes. */
export type LinkTarget =
  | { kind: "id"; q: string } // obsidian://search?query=… (an ID or words)
  | { kind: "note"; path: string; heading?: string }
  | { kind: "page"; path: string }
  | { kind: "web"; url: string }
  | { kind: "none" };
export function linkTarget(href: string, pagePath: string): LinkTarget {
  const h = href.trim();
  if (/^obsidian:/i.test(h)) {
    try {
      const u = new URL(h);
      const q = u.searchParams.get("query");
      if (q) return { kind: "id", q };
      const file = u.searchParams.get("file");
      if (file) return file.endsWith(".html") ? { kind: "page", path: file } : { kind: "note", path: file.replace(/\.md$/, "") + ".md" };
    } catch {
      /* fall through */
    }
    return { kind: "none" };
  }
  if (/^(https?:|mailto:)/i.test(h)) return { kind: "web", url: h };
  if (/^[a-z][\w+.-]*:/i.test(h)) return { kind: "none" }; // other schemes: nothing to open
  const [rawPath, hash] = h.split("#");
  const path = decodeURIComponent(rawPath);
  const base = pagePath.split("/").slice(0, -1);
  for (const part of path.split("/")) {
    if (part === "..") base.pop();
    else if (part && part !== ".") base.push(part);
  }
  const full = base.join("/");
  if (/\.html?$/i.test(full)) return { kind: "page", path: full };
  return { kind: "note", path: /\.md$/i.test(full) ? full : full + ".md", heading: hash ? decodeURIComponent(hash) : undefined };
}
