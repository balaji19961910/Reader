// ---------------------------------------------------------------------------
// Reader as a web app (iPad Safari, any browser): the offline copy (public/sw.js), the update bar, and asking the
// browser to keep downloads. The Mac app (Tauri) and the Android app never run this; `npm run dev` neither.
// ---------------------------------------------------------------------------

declare const __BUILD_ID__: string;
export const BUILD_ID: string = typeof __BUILD_ID__ === "string" ? __BUILD_ID__ : "dev";

/** True in a plain browser, not in the Mac or Android app. */
export const isWebApp = () => !(window as any).__TAURI_INTERNALS__ && !(window as any).__TAURI__ && !(window as any).ReaderNative;
const dev = () => !!(import.meta as any).env?.DEV;

function updateBar(onReload: () => void) {
  if (document.getElementById("web-update")) return;
  const bar = document.createElement("div");
  bar.id = "web-update";
  bar.setAttribute("role", "status");
  bar.innerHTML = `<span>A new version of Reader is ready.</span><button type="button">Reload</button><button type="button" class="web-update-later" aria-label="Later">✕</button>`;
  const [reload, later] = bar.querySelectorAll("button");
  reload.addEventListener("click", onReload);
  later.addEventListener("click", () => bar.remove());
  document.body.appendChild(bar);
}

export async function initWebApp() {
  if (!isWebApp() || dev() || !("serviceWorker" in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.register("/sw.js");
    // reload only when you pressed Reload (the first install also changes the controller)
    let asked = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (asked) location.reload();
    });
    const offer = (w: ServiceWorker | null) =>
      w && navigator.serviceWorker.controller && updateBar(() => ((asked = true), w.postMessage("skip-waiting")));
    offer(reg.waiting);
    reg.addEventListener("updatefound", () => {
      const w = reg.installing;
      w?.addEventListener("statechange", () => w.state === "installed" && offer(w));
    });
    // look for a new version when the app comes back to the front, and every hour
    const check = () => void reg.update().catch(() => {});
    document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && check());
    setInterval(check, 60 * 60_000);
  } catch {
    /* no offline copy (private mode): the app still works online */
  }
  // downloaded audio and books: ask the browser not to clear them when space runs low
  try {
    await navigator.storage?.persist?.();
  } catch {
    /* not supported */
  }
}
