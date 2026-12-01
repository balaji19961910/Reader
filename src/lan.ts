// ---------------------------------------------------------------------------
// Same-Wi-Fi sync between paired devices (docs/SYNC-DESIGN.md §7).
//
// Native code (src-tauri/src/lan.rs on the Mac, LanServer.kt on Android) only moves bytes. Everything that decides
// is here: pairing, request signatures, what each route answers.
//
//   Pairing (once per pair): device A shows a 6-digit code (valid 5 min); B sends proof it knows the code; A proves
//   it back; both derive the same key = HMAC(code, "key", nonceA, nonceB). The key stays in this device's storage
//   (never in git). Every later request carries x-reader-from, x-reader-time, x-reader-sig = HMAC(key, method, path,
//   time); requests older than 2 minutes are refused.
//
//   Routes:  GET  /reader/hello                     who is this (no key needed)
//            POST /reader/pair                      pairing (needs the code)
//            GET  /reader/inventory                 this device's file list
//            GET  /reader/book?id=&offset=&len=     a book's bytes, in chunks
//            GET  /reader/vault                     the vault copy's commit and file list (path → sha)
//            GET  /reader/vault-file?path=          one file of the vault copy
//            GET  /reader/progress                  this device's progress data
//            GET  /reader/audio-has?id=             whether this device has an audio track (its size)
//            GET  /reader/audio?id=&offset=&len=    an audio track's bytes, in chunks
//            GET  /reader/git                       the vault repository, branch and GitHub token, sealed with
//                                                   AES-GCM under a key made from the pair key (the channel itself
//                                                   is plain HTTP: requests are signed, bodies are not encrypted)
// ---------------------------------------------------------------------------

export interface Peer {
  name: string;
  kind: string;
  addresses: string[];
  port: number;
}
interface Req {
  id: number;
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string;
  remote: string;
}
interface Reply {
  status: number;
  type: string;
  body: Uint8Array;
}
/** What this device offers; set by main.ts / study.ts so this module has no app imports. */
export interface Providers {
  device: () => string;
  kind: () => string;
  inventory: () => Promise<unknown>;
  bookBytes: (id: string) => Promise<ArrayBuffer | null>;
  vaultIndex: () => Promise<{ repo: string; branch: string; commit: string; synced: number; files: Record<string, string> } | null>;
  vaultFile: (path: string) => Promise<string | null>;
  progress: () => Promise<unknown>;
  git: () => { repo: string; branch: string; token: string } | null;
  audioSize: (id: string) => Promise<number | null>; // a study track this device can send (its own copy or, on the Mac, Drive's folder)
  audioBytes: (id: string, offset: number, len: number) => Promise<Uint8Array | null>;
  importBook: (fileName: string, data: ArrayBuffer) => Promise<void>;
}

const CHUNK = 4 * 1024 * 1024;
const SKEW = 120_000;
const KEYS = "lan:keys"; // { peer device name: key hex }
const ADDR = "lan:addr:"; // + peer name → "192.168.1.5:8790" (typed or last seen)
let prov: Providers | null = null;
let port = 8790;
let running = false;
let pairing: { code: string; until: number; fails: number } | null = null;
const MAX_TRIES = 5; // wrong codes before pairing closes (a 6-digit code must not be guessable by trying)

// ---- small helpers -----------------------------------------------------------------------------------------
const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
async function hmac(key: string, msg: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", k, enc.encode(msg)));
}
const nonce = () => hex(crypto.getRandomValues(new Uint8Array(16)).buffer);
function b64(u: Uint8Array): string {
  let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}
function unb64(s: string): Uint8Array {
  const bin = atob(s);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}
// Sealing secrets (the GitHub token) for one paired device: AES-GCM, key = SHA-256(pair key + purpose).
async function sealKey(pairKey: string): Promise<CryptoKey> {
  const raw = await crypto.subtle.digest("SHA-256", enc.encode(`${pairKey}\nreader-git-token`));
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}
async function seal(pairKey: string, obj: unknown): Promise<{ iv: string; ct: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await sealKey(pairKey), enc.encode(JSON.stringify(obj)));
  return { iv: b64(iv), ct: b64(new Uint8Array(ct)) };
}
async function unseal<T>(pairKey: string, box: { iv: string; ct: string }): Promise<T> {
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(box.iv) }, await sealKey(pairKey), unb64(box.ct));
  return JSON.parse(new TextDecoder().decode(pt));
}
const json = (status: number, obj: unknown): Reply => ({ status, type: "application/json", body: enc.encode(JSON.stringify(obj)) });
function keys(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(KEYS) || "{}");
  } catch {
    return {};
  }
}
const saveKeys = (k: Record<string, string>) => localStorage.setItem(KEYS, JSON.stringify(k));
export const pairedDevices = () => Object.keys(keys());
export function forget(peer: string) {
  const k = keys();
  delete k[peer];
  saveKeys(k);
}

// ---- the native bridge (Mac: Tauri commands; Android: ReaderNative) -----------------------------------------
const android = () => (window as any).ReaderNative?.lanStart ? (window as any).ReaderNative : null;
const tauri = () => !android() && !!((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__);
export const lanAvailable = () => !!android() || tauri();
async function invoke<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}
const fetchWaiters = new Map<string, (r: { status: number; body: Uint8Array } | Error) => void>();
async function nativeFetch(url: string, method: string, headers: Record<string, string>, body = ""): Promise<{ status: number; body: Uint8Array }> {
  const a = android();
  if (a) {
    const reqId = nonce();
    return new Promise((ok, fail) => {
      const t = setTimeout(() => (fetchWaiters.delete(reqId), fail(new Error("The other device did not answer in time."))), 40_000);
      fetchWaiters.set(reqId, (r) => (clearTimeout(t), r instanceof Error ? fail(r) : ok(r)));
      a.lanFetch(reqId, url, method, JSON.stringify(headers), body);
    });
  }
  const r = await invoke<{ status: number; body_b64: string }>("lan_fetch", { url, method, headers: Object.entries(headers), body });
  return { status: r.status, body: unb64(r.body_b64) };
}
async function respond(id: number, r: Reply) {
  const a = android();
  if (a) a.lanRespond(id, r.status, r.type, b64(r.body));
  else await invoke("lan_respond", { id, status: r.status, contentType: r.type, bodyB64: b64(r.body) });
}
export async function peers(): Promise<Peer[]> {
  const a = android();
  if (a) {
    try {
      return JSON.parse(a.lanPeers());
    } catch {
      return [];
    }
  }
  return tauri() ? invoke<Peer[]>("lan_peers", {}) : [];
}

// ---- server: answer requests from paired devices ----------------------------------------------------------
async function verify(r: Req): Promise<string | null> {
  const from = r.headers["x-reader-from"] || "";
  const time = Number(r.headers["x-reader-time"] || 0);
  const key = keys()[from];
  if (!key || !time || Math.abs(Date.now() - time) > SKEW) return null;
  const want = await hmac(key, `${r.method}\n${r.path}\n${time}`);
  return want === (r.headers["x-reader-sig"] || "") ? from : null;
}
async function route(r: Req): Promise<Reply> {
  if (!prov) return json(503, { error: "not ready" });
  const url = new URL(r.path, "http://x");
  const p = url.pathname;
  if (p === "/reader/hello") return json(200, { app: "reader", device: prov.device(), kind: prov.kind(), pairing: !!pairing && pairing.until > Date.now() });
  if (p === "/reader/pair" && r.method === "POST") {
    if (!pairing || pairing.until < Date.now()) return json(403, { error: "Pairing is not open on this device. Show the code first." });
    let b: { device?: string; kind?: string; nonce?: string; proof?: string };
    try {
      b = JSON.parse(r.body || "{}");
    } catch {
      return json(400, { error: "bad request" });
    }
    if (!b.device || !b.nonce || b.proof !== (await hmac(pairing.code, `pair\n${b.device}\n${b.nonce}`))) {
      if (++pairing.fails >= MAX_TRIES) pairing = null;
      return json(401, { error: pairing ? "Wrong code." : "Wrong code. Pairing is closed: show a new code." });
    }
    const mine = nonce();
    const key = await hmac(pairing.code, `key\n${mine}\n${b.nonce}`);
    const proof = await hmac(pairing.code, `ok\n${prov.device()}\n${mine}`);
    const k = keys();
    k[b.device] = key;
    saveKeys(k);
    if (r.remote) localStorage.setItem(ADDR + b.device, `${r.remote}:${port}`); // a guess; their own port comes with hello
    pairing = null;
    window.dispatchEvent(new CustomEvent("lan-paired", { detail: { device: b.device } }));
    return json(200, { device: prov.device(), kind: prov.kind(), nonce: mine, proof });
  }
  const from = await verify(r);
  if (!from) return json(401, { error: "Not paired, or the clocks differ by more than 2 minutes." });
  if (r.remote && r.headers["x-reader-port"]) localStorage.setItem(ADDR + from, `${r.remote}:${r.headers["x-reader-port"]}`);
  if (p === "/reader/inventory") return json(200, await prov.inventory());
  if (p === "/reader/book") {
    const data = await prov.bookBytes(url.searchParams.get("id") || "");
    if (!data) return json(404, { error: "That book is not on this device." });
    const off = Math.max(0, Number(url.searchParams.get("offset") || 0));
    const len = Math.min(CHUNK, Math.max(0, Number(url.searchParams.get("len") || CHUNK)));
    return { status: 200, type: "application/octet-stream", body: new Uint8Array(data, Math.min(off, data.byteLength), Math.max(0, Math.min(len, data.byteLength - off))) };
  }
  if (p === "/reader/vault") return json(200, (await prov.vaultIndex()) || {});
  if (p === "/reader/vault-file") {
    const t = await prov.vaultFile(url.searchParams.get("path") || "");
    return t == null ? json(404, { error: "no such file" }) : { status: 200, type: "text/plain; charset=utf-8", body: enc.encode(t) };
  }
  if (p === "/reader/progress") return json(200, await prov.progress());
  if (p === "/reader/audio-has") {
    const n = await prov.audioSize(url.searchParams.get("id") || "");
    return n ? json(200, { size: n }) : json(404, { error: "not on this device" });
  }
  if (p === "/reader/audio") {
    const off = Math.max(0, Number(url.searchParams.get("offset") || 0));
    const len = Math.min(CHUNK, Math.max(0, Number(url.searchParams.get("len") || CHUNK)));
    const b = await prov.audioBytes(url.searchParams.get("id") || "", off, len);
    return b ? { status: 200, type: "application/octet-stream", body: b } : json(404, { error: "not on this device" });
  }
  if (p === "/reader/git") {
    const g = prov.git();
    return g?.token ? json(200, await seal(keys()[from], g)) : json(404, { error: "git is not set up on this device" });
  }
  return json(404, { error: "no such route" });
}
async function onRequest(r: Req) {
  let reply: Reply;
  try {
    reply = await route(r);
  } catch (e: any) {
    reply = json(500, { error: String(e?.message || e) });
  }
  await respond(r.id, reply);
}

/** Start listening and announcing this device (while the app runs). */
export async function startLan(p: Providers, wantedPort = 8790): Promise<string> {
  prov = p;
  if (running || !lanAvailable()) return running ? "running" : "not available on this platform";
  port = wantedPort;
  const detail = (e: Event) => {
    const d = (e as CustomEvent).detail;
    return typeof d === "string" ? JSON.parse(d) : d;
  };
  if (android()) {
    window.addEventListener("lan-request", (e) => void onRequest(detail(e)));
    window.addEventListener("lan-fetch", (e) => {
      const d = detail(e);
      const w = fetchWaiters.get(d.reqId);
      fetchWaiters.delete(d.reqId);
      w?.(d.error ? new Error(d.error) : { status: d.status, body: unb64(d.body_b64 || "") });
    });
    const got = android().lanStart(port, p.device(), p.kind());
    if (got < 0) return `Port ${port} is in use.`;
  } else {
    const { listen } = await import("@tauri-apps/api/event");
    await listen<Req>("lan-request", (e) => void onRequest(e.payload));
    await invoke<number>("lan_start", { port, name: p.device(), kind: p.kind() });
  }
  running = true;
  return "running";
}

/** Open pairing on this device for 5 minutes and return the code to show. */
export function openPairing(): string {
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, "0");
  pairing = { code, until: Date.now() + 5 * 60_000, fails: 0 };
  return code;
}

// ---- client: talk to a paired device -----------------------------------------------------------------------
async function addressOf(peer: string): Promise<string | null> {
  const seen = (await peers()).find((x) => x.name === peer);
  if (seen?.addresses?.length) {
    const v4 = seen.addresses.find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a)) || seen.addresses[0];
    return `${v4}:${seen.port}`;
  }
  return localStorage.getItem(ADDR + peer);
}
async function call(peer: string, method: string, path: string, body = ""): Promise<{ status: number; body: Uint8Array }> {
  const addr = await addressOf(peer);
  if (!addr) throw new Error(`${peer} is not on this Wi-Fi (or its address is unknown).`);
  const key = keys()[peer];
  if (!key) throw new Error(`Pair with ${peer} first (⚙ → Devices on this Wi-Fi).`);
  const time = Date.now();
  const sig = await hmac(key, `${method}\n${path}\n${time}`);
  const r = await nativeFetch(`http://${addr}${path}`, method, {
    "x-reader-from": prov!.device(),
    "x-reader-time": String(time),
    "x-reader-sig": sig,
    "x-reader-port": String(port),
  }, body);
  if (r.status === 401) throw new Error(`${peer} did not accept this device. Pair again.`);
  return r;
}
const callJson = async <T>(peer: string, path: string): Promise<T> => JSON.parse(new TextDecoder().decode((await call(peer, "GET", path)).body));

/** Pair with a device by its address ("192.168.1.5:8790") and the code it shows. */
export async function pair(address: string, code: string): Promise<string> {
  if (!prov) throw new Error("Same-Wi-Fi sync has not started.");
  const hello = JSON.parse(new TextDecoder().decode((await nativeFetch(`http://${address}/reader/hello`, "GET", {})).body));
  if (hello.app !== "reader") throw new Error("That address is not a Reader device.");
  const mine = nonce();
  const body = JSON.stringify({ device: prov.device(), kind: prov.kind(), nonce: mine, proof: await hmac(code, `pair\n${prov.device()}\n${mine}`) });
  const r = await nativeFetch(`http://${address}/reader/pair`, "POST", { "content-type": "application/json" }, body);
  const d = JSON.parse(new TextDecoder().decode(r.body));
  if (r.status !== 200) throw new Error(d.error || `Pairing failed (${r.status}).`);
  if (d.proof !== (await hmac(code, `ok\n${d.device}\n${d.nonce}`))) throw new Error("The other device could not prove it knows the code.");
  const k = keys();
  k[d.device] = await hmac(code, `key\n${d.nonce}\n${mine}`);
  saveKeys(k);
  localStorage.setItem(ADDR + d.device, address);
  return d.device;
}

/** Copy a book from a paired device, in 4 MB chunks, and add it to this library. */
export async function getBook(peer: string, id: string, onProgress?: (done: number, total: number) => void): Promise<string> {
  const inv = await callJson<{ items: { id: string; fileName: string; size: number; title: string }[] }>(peer, "/reader/inventory");
  const item = inv.items.find((x) => x.id === id);
  if (!item) throw new Error(`${peer} no longer has that book.`);
  const out = new Uint8Array(item.size);
  let off = 0;
  while (off < item.size) {
    const r = await call(peer, "GET", `/reader/book?id=${encodeURIComponent(id)}&offset=${off}&len=${CHUNK}`);
    if (r.status !== 200) throw new Error(`${peer} could not send the book (${r.status}).`);
    if (!r.body.length) break;
    out.set(r.body, off);
    off += r.body.length;
    onProgress?.(off, item.size);
  }
  if (off !== item.size) throw new Error(`The copy stopped at ${Math.round(off / 1e6)} of ${Math.round(item.size / 1e6)} MB.`);
  await prov!.importBook(item.fileName, out.buffer);
  return item.title;
}

export const peerProgress = (peer: string) => callJson<unknown>(peer, "/reader/progress");
export const peerVaultIndex = (peer: string) => callJson<{ repo: string; branch: string; commit: string; synced: number; files: Record<string, string> }>(peer, "/reader/vault");
/** The size of an audio track on a paired device, or null when it does not have it (or is not around). */
export async function peerAudioSize(peer: string, id: string): Promise<number | null> {
  const r = await call(peer, "GET", `/reader/audio-has?id=${encodeURIComponent(id)}`);
  return r.status === 200 ? Number(JSON.parse(new TextDecoder().decode(r.body)).size) || null : null;
}
/** Copy an audio track from a paired device in 4 MB chunks; `write` stores each chunk where it belongs. */
export async function getAudio(
  peer: string,
  id: string,
  size: number,
  write: (offset: number, bytes: Uint8Array) => Promise<void> | void,
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  let off = 0;
  while (off < size) {
    if (signal?.aborted) throw new Error("cancelled");
    const r = await call(peer, "GET", `/reader/audio?id=${encodeURIComponent(id)}&offset=${off}&len=${CHUNK}`);
    if (r.status !== 200) throw new Error(`${peer} could not send the audio (${r.status}).`);
    if (!r.body.length) break;
    await write(off, r.body);
    off += r.body.length;
    onProgress?.(off, size);
  }
  if (off !== size) throw new Error(`The copy from ${peer} stopped at ${Math.round(off / 1e6)} of ${Math.round(size / 1e6)} MB.`);
}
/** A paired device's vault repository and token (null when it has none). Unsealed with the pair key. */
export async function peerGit(peer: string): Promise<{ repo: string; branch: string; token: string } | null> {
  const r = await call(peer, "GET", "/reader/git");
  if (r.status !== 200) return null;
  return unseal(keys()[peer], JSON.parse(new TextDecoder().decode(r.body)));
}
export async function peerVaultFile(peer: string, path: string): Promise<string> {
  const r = await call(peer, "GET", `/reader/vault-file?path=${encodeURIComponent(path)}`);
  if (r.status !== 200) throw new Error(`${peer}: ${path} (${r.status})`);
  return new TextDecoder().decode(r.body);
}

// main.ts owns the book library; it registers how a received book is added.
let importer: ((fileName: string, data: ArrayBuffer) => Promise<void>) | null = null;
export function setBookImporter(f: (fileName: string, data: ArrayBuffer) => Promise<void>) {
  importer = f;
}
export async function importReceived(fileName: string, data: ArrayBuffer) {
  if (!importer) throw new Error("The library is not ready.");
  await importer(fileName, data);
}
