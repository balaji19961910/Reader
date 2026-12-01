// Reader's offline copy for the web app (iPad, any browser). The Mac and Android apps do not use it.
// vite.config.ts fills BUILD and CORE when it builds (dist/sw.js): every deploy is a new BUILD, so the browser finds
// the new version, the page shows "Update ready", and Reload switches to it.
//   * CORE (the page, its scripts and styles, icons, the page libraries) is saved when the new version installs;
//     files the old version already had are copied from its cache, not downloaded again.
//   * Other files of the app (Python, PDF fonts) are saved the first time they are used.
//   * The page itself: network first, so an online launch gets the newest one; offline, the saved one.
//   * Requests to other sites (GitHub, Google Drive) are never touched.
//   * An HTML answer for a script, stylesheet or font (a host's fallback page while a deploy rolls out) is never
//     saved, and one saved by an older version is not used. public/404.html keeps Cloudflare from sending it at all.
const BUILD = "__BUILD__";
const CORE = __CORE__;
const CACHE = `reader-${BUILD}`;

self.addEventListener("install", (e) => {
  e.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      const old = (await caches.keys()).filter((k) => k !== CACHE && k.startsWith("reader-"));
      for (const url of CORE) {
        let hit = null;
        if (!/\/(index\.html)?$/.test(url)) for (const k of old) if ((hit = await (await caches.open(k)).match(url))) break;
        try {
          const r = hit || (await fetch(url, { cache: "no-cache" }));
          if (r.ok && !wrongPage(new URL(url, self.location.origin), r)) await cache.put(url, r);
        } catch {
          /* offline while installing: it is saved when it is next used */
        }
      }
    })(),
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k !== CACHE && k.startsWith("reader-")) await caches.delete(k);
      await self.clients.claim();
    })(),
  );
});

// the page asks for the waiting version to take over (Reload in the update bar)
self.addEventListener("message", (e) => {
  if (e.data === "skip-waiting") self.skipWaiting();
});

/** An HTML answer for something that is not a page (a script, a stylesheet, a font): the host's fallback page. */
const wrongPage = (url, r) => !/\.html?$|\/$/.test(url.pathname) && (r.headers.get("content-type") || "").includes("text/html");

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  if (req.mode === "navigate") {
    e.respondWith(
      (async () => {
        try {
          const r = await fetch(req);
          if (r.ok) (await caches.open(CACHE)).put("/", r.clone());
          return r;
        } catch {
          return (await caches.match("/")) || (await caches.match("/index.html")) || Response.error();
        }
      })(),
    );
    return;
  }
  e.respondWith(
    (async () => {
      const hit = await caches.match(req, { ignoreSearch: url.pathname.startsWith("/assets/") });
      if (hit && !wrongPage(url, hit)) return hit;
      const r = await fetch(req);
      // a file missing from this deploy can come back as the app's page (HTML): never save that under its name
      if (r.ok && r.type === "basic" && !wrongPage(url, r)) (await caches.open(CACHE)).put(req, r.clone());
      return r;
    })(),
  );
});
